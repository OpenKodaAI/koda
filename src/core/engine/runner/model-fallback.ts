import type { WriteTx } from '../../db';
import { requireRun } from '../runs/rows';
import { KodaError, toIso } from '../../kernel';
import type { RunTransitions } from '../runs/ports';
import { countSlots, limitFull } from '../scheduler/slots';
import type { RunFacts, StepDeps, StepOutcome } from './model-step';
import { modelNames } from './model-names';
import { fallbackBlocked, modelNotice } from './model-notice';
import type { RoutedModel, RunnerRouting } from './ports';

const MAX_MODEL_HOPS = 2;

export type Failed = Extract<StepOutcome, { kind: 'failed' }>;
export type Next = StepOutcome | { kind: 'switch'; modelId: string; sessionId?: string };
export type Moving = Next | Promise<Next>;
export interface Deps extends StepDeps {
  transitions: RunTransitions;
}

/** Why a model was left, and when it has something to give again. */
interface Left {
  reason: string;
  resetAt: number | null;
}

function confirmFallback(
  d: Deps,
  tx: WriteTx,
  run: RunFacts,
  source: RoutedModel,
  to: RoutedModel,
) {
  const routing = d.ports.routing;
  const fresh = routing?.select({ ...run, modelId: to.modelId });
  const grant = routing?.fallbacks(run.agentId, run.runId).find((f) => f.modelId === to.modelId);
  if (
    !routing ||
    !grant ||
    fresh?.credentialId !== to.credentialId ||
    fresh.connectionId !== to.connectionId ||
    fresh.runtime !== to.runtime ||
    fresh.cooldownUntil !== null ||
    (!grant.allowCrossing && routing.crosses(source, to)) ||
    requireRun(tx, run.runId).status !== 'running'
  )
    throw new KodaError('handoff.failed');
}

function move(
  d: Deps,
  run: RunFacts,
  source: RoutedModel,
  to: RoutedModel,
  { reason, resetAt }: Left,
  discard?: Failed['discardPartial'],
): Moving {
  const { ctx } = d;
  const current = requireRun(ctx.db, run.runId);
  const runtime = to.runtime ?? 'native';
  const crosses = runtime !== current.runtime;
  const change = (tx: WriteTx, sessionId: string): Next => {
    if (crosses) {
      confirmFallback(d, tx, run, source, to);
      tx.conn
        .prepare('update runs set session_id=? where session_id=? and queue_ord>=?')
        .run(sessionId, run.sessionId, current.queue_ord);
    }
    discard?.(tx);
    const payload = {
      ...{ from: run.modelId, to: to.modelId, reason },
      ...(resetAt !== null && resetAt > ctx.clock.now() ? { resetsAt: toIso(resetAt) } : {}),
    };
    tx.conn
      .prepare('update runs set model_id = ?, provider_connection_id = ?,runtime=? where id = ?')
      .run(to.modelId, to.connectionId, runtime, run.runId);
    if (crosses) ctx.cli?.verifyRun(run.runId, to);
    ctx.log.append(tx, sessionId, {
      type: 'model.fallback',
      principal: 'system',
      runId: run.runId,
      payload,
    });
    const [left = run.modelId, taken = to.modelId] = modelNames(tx, run.modelId, to.modelId);
    modelNotice(ctx, tx, { ...run, sessionId }, 'run.notice.model_fallback', {
      from: left,
      to: taken,
    });
    // Moving a running chat must not oversubscribe the destination connection (L06 §5.4).
    const full = limitFull(ctx, countSlots(tx, run.runId), {
      id: run.runId,
      agent_id: run.agentId,
      provider_connection_id: to.connectionId,
      host_id: requireRun(tx, run.runId).host_id,
    });
    if (full) {
      d.transitions.apply(run.runId, 'condition', 'system', { holdReason: full }, tx);
      return { kind: 'gated' };
    }
    return { kind: 'switch', modelId: to.modelId, sessionId };
  };
  if (!crosses) return ctx.db.write((tx) => change(tx, run.sessionId));
  if (!ctx.cli) return { kind: 'failed', error: new KodaError('handoff.failed'), resetAt: null };
  return ctx.cli.transfer({ ...run, principal: 'system' }, change);
}

/** Count persisted hops as well as those made since dispatch. A resume grants no extra hops. */
export function fallback(
  d: Deps,
  routing: RunnerRouting,
  run: RunFacts,
  source: RoutedModel,
  { code, resetAt }: { code: string; resetAt: number | null },
  discard?: Failed['discardPartial'],
): Moving | null {
  const history = d.ctx.db.conn
    .prepare(
      `
    select json_extract(payload, '$.from') as source, json_extract(payload, '$.to') as target
    from session_events where run_id=? and type='model.fallback' order by seq limit ?
  `,
    )
    .all(run.runId, MAX_MODEL_HOPS) as { source: string; target: string }[];
  if (history.length >= MAX_MODEL_HOPS) return null;
  const tried = new Set(history.flatMap((h) => [h.source, h.target]));
  tried.add(run.modelId);
  for (const proposal of routing.fallbacks(run.agentId, run.runId)) {
    const { modelId } = proposal;
    if (tried.has(modelId)) continue;
    const target = routing.select({ ...run, modelId });
    if (!target || target.cooldownUntil !== null) continue;
    if (
      source.runtime &&
      source.runtime !== 'native' &&
      target.runtime === source.runtime &&
      target.credentialId !== source.credentialId
    )
      continue;
    if (!proposal.allowCrossing && routing.crosses(source, target)) {
      d.ctx.db.write((tx) => fallbackBlocked(d.ctx, tx, run, modelId, 'crossing'));
      continue;
    }
    const reason = code.replace(/^(provider|model)\./, '');
    return move(d, run, source, target, { reason, resetAt }, discard);
  }
  return null;
}
