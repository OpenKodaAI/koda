import type { WriteTx } from '../../db';
import { appendMessage, nextOrd } from '../messages/append';
import type { EngineCtx } from '../runs/context';
import { modelNames } from './model-names';
import type { RunFacts } from './model-step';

/** L06 §3.4: a translated notice in the same transaction as its routing event. */
export function modelNotice(
  ctx: EngineCtx,
  tx: WriteTx,
  run: Pick<RunFacts, 'runId' | 'sessionId' | 'conversationId'>,
  key: string,
  params?: Record<string, string>,
): void {
  appendMessage(
    ctx.log,
    tx,
    run.sessionId,
    {
      messageId: ctx.ids.next('msg'),
      ord: nextOrd(tx, run.conversationId),
      author: { kind: 'system' },
      blocks: [],
      runId: run.runId,
      notice: { kind: 'run', key, ...(params ? { params } : {}) },
    },
    'system',
  );
}

export function adjustedEffort(ctx: EngineCtx, tx: WriteTx, run: RunFacts, to: string) {
  const seen = tx.conn
    .prepare(
      "select 1 from session_events where session_id = ? and type='model.effort_adjusted' limit 1",
    )
    .get(run.sessionId);
  if (seen) return;
  const { modelId, effort: from } = run;
  ctx.log.append(tx, run.sessionId, {
    type: 'model.effort_adjusted',
    principal: 'system',
    runId: run.runId,
    payload: { from, to, modelId },
  });
  const [model = modelId] = modelNames(tx, modelId);
  modelNotice(ctx, tx, run, 'run.notice.model_effort_adjusted', { from, to, model });
}

/** A model of the chain that the run may not use, or that its host cannot reach (L24b §5.15). */
export function fallbackBlocked(
  ctx: EngineCtx,
  tx: WriteTx,
  run: Pick<RunFacts, 'runId' | 'sessionId' | 'conversationId'>,
  to: string,
  reason: 'crossing' | 'unreachable',
) {
  ctx.log.append(tx, run.sessionId, {
    type: 'model.fallback_blocked',
    principal: 'system',
    runId: run.runId,
    payload: { to, reason },
  });
  const key =
    reason === 'crossing'
      ? 'run.notice.model_fallback_blocked'
      : 'run.notice.model_fallback_unreachable';
  const [name = to] = modelNames(tx, to);
  modelNotice(ctx, tx, run, key, { to: name });
}
