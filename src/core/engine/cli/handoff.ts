import { idSchema } from '@koda/contracts/schemas/ids';
import type { Principal } from '@koda/contracts/principal';
import { summaryInstructions, validSummary } from '../../context';
import type { WriteTx } from '../../db';
import { KodaError, isKodaError } from '../../kernel';
import { sameRole, type ResolvedRole } from '../../model-policy';
import { activeSession, openSession } from '../sessions/sessions';
import type { RunFacts } from '../runner/model-step';
import { requireRun } from '../runs/rows';
import { needsHandoff, saved } from './state';
import { verifyRun } from './authority';
import { key, type CliHost } from './host';
import type { CliChoice } from './ports';
import type { Processes } from './process';
import { strandsHistory } from './reuse';
import type { RoutedModel } from '../runner/ports';

type Model = {
  runtime: string;
  modelId: string | null | undefined;
  connection: string | null | undefined;
};
type Transfer = {
  sessionId: string;
  agentId: string;
  conversationId: string;
  modelId: string;
  principal: Principal;
  runId?: string;
  signal?: AbortSignal;
};
const MAX_SUMMARY = 8000;
const TIMEOUT = 60_000;
function ready(host: CliHost, from: Transfer) {
  if (host.ctx.killSwitch.isEngaged()) throw new KodaError('guardrail.killed');
  const prior = activeSession(host.ctx.db, from.conversationId);
  if (
    from.signal?.aborted ||
    !prior ||
    prior.id !== from.sessionId ||
    host.ctx.compactions?.busy(prior.id)
  )
    throw new KodaError('handoff.failed');
  return prior;
}
async function visibleHistory({ ctx, deps }: CliHost, { sessionId, modelId }: Transfer) {
  const visible = await deps.context.messages.history(sessionId);
  const current = ctx.compactions?.forHandoff?.(sessionId, visible, modelId);
  const entries = (current?.entries ?? visible).filter(
    (m) =>
      m.branch === 'current' &&
      m.status !== 'streaming' &&
      m.status !== 'superseded' &&
      m.status !== 'deleted',
  );

  return { current, entries };
}
type Selection = { role?: ResolvedRole; tail?: string };

function checkRole({ deps }: CliHost, from: Transfer, { role }: Selection) {
  if (!role) return;
  const current = deps.role.resolveRole('title', {
    forModelId: from.modelId,
    agentId: from.agentId,
  });
  if (!sameRole(role, current)) throw new KodaError('handoff.failed');
}

async function summary(host: CliHost, from: Transfer, signal: AbortSignal, selected: Selection) {
  const { deps } = host;
  const { sessionId, agentId, conversationId, modelId } = from;
  const { current, entries } = await visibleHistory(host, from);
  const clean = (value: string) => deps.context.redactor.redact(value).text;
  // Without a summary model only one message carries over. Skip the empty reply of a refused attempt
  // and the message being dispatched, which the turn delivers itself.
  const pending = from.runId ? deps.context.runs.run(from.runId)?.inputMessageId : null;
  const last = entries.findLast((m) => m.text && m.messageId !== pending) ?? entries.at(-1);
  const previous = current?.preamble ?? deps.context.messages.handoffSummary(sessionId);
  const tail = clean(last?.text ?? previous ?? '').slice(0, MAX_SUMMARY);
  if (!last && !previous) return tail;
  const options = { forModelId: modelId, agentId };
  const role = deps.role.resolveRole('title', options);
  if (!role) return tail;
  const prompt = [previous, ...entries.map((m) => '[' + m.kind + '] ' + m.text)]
    .filter(Boolean)
    .join('\n');
  ready(host, from);
  if (signal.aborted) throw new KodaError('handoff.failed');
  selected.role = role;
  if (role.runtime !== 'native') selected.tail = tail;
  const result = await deps
    .oneShot(
      {
        modelId: role.modelId,
        purpose: 'handoff',
        system: summaryInstructions() + '\nUse at most 8000 characters.',
        prompt: deps.context.envelope.wrap('session:' + sessionId, clean(prompt.slice(-64_000))),
        maxOutputTokens: 2400,
        signal,
        attribution: {
          sessionId,
          conversationId,
          agentId: idSchema('agt').parse(agentId),
          ...(from.runId ? { runId: from.runId } : {}),
        },
      },
      { forModelId: modelId, role },
    )
    .catch((error: unknown) => {
      if (
        role.runtime === 'native' ||
        signal.aborted ||
        !isKodaError(error) ||
        ![
          'runtime.start_timeout',
          'runtime.protocol_error',
          'runtime.one_shot_unsupported',
        ].includes(error.code)
      )
        throw error;
      return null;
    });
  if (!result) return tail;
  const text = clean(result.text).trim().slice(0, MAX_SUMMARY);
  if (!validSummary(text, false)) throw new KodaError('handoff.failed');
  return text;
}
export function handoffs(
  host: CliHost,
  { sessions, dispose }: Pick<Processes, 'sessions' | 'dispose'>,
) {
  const jobs = new Set<AbortController>();
  function requiresTransfer(
    owner: Pick<CliChoice, 'sessionId' | 'agentId'>,
    source: Model | undefined,
    target: Model,
  ) {
    if (
      source &&
      (source.runtime !== target.runtime ||
        (target.runtime !== 'native' && source.connection !== target.connection))
    )
      return true;
    if (!owner.sessionId) return false;
    const pin = saved(host.ctx, { sessionId: owner.sessionId, agentId: owner.agentId });
    return !!pin && needsHandoff(pin, !!source && source.modelId !== target.modelId);
  }
  /**
   * The next program works in the same session (L05 §5.14). A thread that it cannot go on with is
   * forgotten, and the one after it starts with the history of the session.
   */
  async function stay<T>(from: Transfer, commit: (tx: WriteTx, sessionId: string) => T) {
    const { ctx } = host;
    ready(host, from);
    const process = sessions.get(key(from));
    if (process) await dispose(process);
    return ctx.db.write((tx) => {
      ready(host, from);
      tx.conn
        .prepare('delete from runtime_sessions where session_id=? and agent_id=?')
        .run(from.sessionId, from.agentId);
      return commit(tx, from.sessionId);
    });
  }
  async function transfer<T>(from: Transfer, commit: (tx: WriteTx, sessionId: string) => T) {
    const { ctx, deps } = host;
    if (deps.followed) return stay(from, commit);
    const prior = ready(host, from);
    const ctl = new AbortController();
    jobs.add(ctl);
    const cut = new AbortController();
    const stop = ctx.clock.setTimer(TIMEOUT, () => cut.abort());
    const signal = from.signal ? AbortSignal.any([from.signal, ctl.signal]) : ctl.signal;
    const call = AbortSignal.any([signal, cut.signal]);
    const selected: Selection = {};
    const aborted = new Promise<string>((resolve, reject) =>
      call.addEventListener(
        'abort',
        () => {
          if (!signal.aborted && selected.tail !== undefined) resolve(selected.tail);
          else reject(new KodaError('handoff.failed'));
        },
        { once: true },
      ),
    );
    try {
      const text = await Promise.race([summary(host, from, call, selected), aborted]);
      checkRole(host, from, selected);
      const id = ctx.ids.next('ses');
      const bind = (tx: WriteTx, blob?: string) => {
        const latest = ready(host, from);
        if (signal.aborted || latest.last_seq !== prior.last_seq)
          throw new KodaError('handoff.failed');
        // Blob storage can outlive the authorization that produced the summary or fallback.
        checkRole(host, from, selected);
        openSession(ctx, tx, {
          conversationId: from.conversationId,
          reason: 'handoff',
          seed: 'handoff',
          id,
          parentSeq: prior.last_seq,
          principal: from.principal,
        });
        if (blob)
          tx.conn.prepare('update sessions set handoff_summary_blob=? where id=?').run(blob, id);
        return commit(tx, id);
      };
      if (!text) return ctx.db.write((tx) => bind(tx));
      let saved: { value: T } | undefined;
      await deps.blobs.put(
        Buffer.from(text),
        { kind: 'compaction_summary', id },
        {
          bind(tx, blob) {
            saved = { value: bind(tx, blob) };
          },
        },
      );
      if (!saved) throw new KodaError('handoff.failed');
      return saved.value;
    } catch (error) {
      if (ctx.killSwitch.isEngaged()) throw new KodaError('guardrail.killed');
      if (isKodaError(error) && error.code === 'guardrail.killed') throw error;
      throw new KodaError('handoff.failed');
    } finally {
      stop();
      jobs.delete(ctl);
    }
  }
  async function boundary(run: RunFacts, signal: AbortSignal, model: RoutedModel | null) {
    const { ctx } = host;
    const row = requireRun(ctx.db, run.runId);
    // A run that stays in its session and has worked already has a thread of its own there.
    const began = host.deps.followed && row.steps_count > 0;
    const source = ctx.db.conn
      .prepare(
        `select runtime,model_id as modelId,provider_connection_id as connection from runs
      where agent_id=? and session_id=? and queue_ord<? and started_at is not null order by queue_ord desc limit 1`,
      )
      .get(run.agentId, run.sessionId, began ? -1 : row.queue_ord) as
      { runtime: string; modelId: string; connection: string } | undefined;
    if (
      !requiresTransfer(run, source, {
        runtime: row.runtime,
        modelId: row.model_id,
        connection: row.provider_connection_id,
      }) &&
      !(
        model &&
        row.runtime !== 'native' &&
        (await strandsHistory(host, sessions, run, signal, model))
      )
    )
      return run;
    const sessionId = await transfer(
      { ...run, principal: 'system', signal, modelId: source?.modelId ?? row.model_id },
      (tx, id) => {
        if (requireRun(tx, run.runId).status !== 'running') throw new KodaError('handoff.failed');
        tx.conn
          .prepare('update runs set session_id=? where session_id=? and queue_ord>=?')
          .run(id, run.sessionId, row.queue_ord);
        verifyRun(host, run.runId);
        return id;
      },
    );
    return { ...run, sessionId };
  }
  return {
    requiresTransfer,
    transfer,
    boundary,
    stop() {
      for (const job of jobs) job.abort();
    },
  };
}
