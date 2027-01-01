import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import { isKodaError } from '../../kernel';
import { attendedRun, checkRun, type EnqueueInput } from '../queue/check-run';
import { insertRun } from '../queue/enqueue';
import { moveBehind } from '../queue/order';
import type { EngineCtx } from '../runs/context';
import type { RunAgent } from '../runs/ports';
import { readRun, type RunRow } from '../runs/rows';
import { isMember } from './member-rows';
import { directWorker } from './start';
import { requestById } from './worker-rows';

/**
 * The members that answer a message which names nobody, once that is decided (L19 §5.1.1). The run
 * of the lead is in the queue already. The lead keeps it when it is one of them, and otherwise it
 * goes to the first of them; the others stand right behind it, as after an `@everyone`.
 */

/** A refusal leaves this member out. Anything else is a fault and rolls the decision back. */
function allowed<T>(check: () => T): T | undefined {
  try {
    return check();
  } catch (error) {
    if (!isKodaError(error) || error.code === 'core.internal') throw error;
    return undefined;
  }
}

const fits = (ctx: EngineCtx, text: string, agent: RunAgent): boolean =>
  allowed(() => {
    ctx.messageFits?.(text, agent);
    return true;
  }) === true;

function handOver(ctx: EngineCtx, tx: WriteTx, run: RunRow, input: EnqueueInput): boolean {
  const checks = allowed(() => checkRun(ctx, tx, input));
  if (!checks) return false;
  tx.conn
    .prepare(
      `update runs set agent_id = ?, runtime = ?, model_id = ?, provider_connection_id = ?,
         effort = ?, permission_mode = ?, updated_at = ? where id = ?`,
    )
    .run(
      input.agent.id,
      checks.runtime,
      checks.modelId,
      checks.connectionId,
      checks.conv?.effort ?? input.agent.effort,
      checks.mode,
      ctx.clock.now(),
      run.id,
    );
  ctx.touch(tx, run.conversation_id, run.agent_id);
  ctx.touch(tx, run.conversation_id, input.agent.id);
  return true;
}

export function answerWith(
  ctx: EngineCtx,
  tx: WriteTx,
  decided: {
    messageId: string;
    runId: string;
    text: string;
    principal: Principal;
    agentIds: readonly string[];
  },
): void {
  const { messageId, text, principal } = decided;
  const run = readRun(tx, decided.runId);
  if (run?.status !== 'queued' || requestById(tx, messageId)?.state !== 'open') return;
  const agents = decided.agentIds.flatMap((id): RunAgent[] => {
    const agent = ctx.agents.get(id);
    const here = agent?.state === 'active' && isMember(tx, run.conversation_id, id);
    return agent && here ? [agent] : [];
  });
  const others = agents.filter((agent) => agent.id !== run.agent_id);
  let leadAnswers = agents.length !== others.length;
  const behind: string[] = [];
  for (const agent of others) {
    if (!fits(ctx, text, agent)) continue;
    const input: EnqueueInput = {
      sessionId: run.session_id,
      conversationId: run.conversation_id,
      agent,
      provenance: attendedRun('channel', principal),
      inputMessageId: messageId,
      inputOrigin: 'send',
    };
    let runId = run.id;
    if (!leadAnswers) {
      if (!handOver(ctx, tx, run, input)) continue;
      // What is left is like an answer to a mention: no run of this request leads it.
      tx.conn.prepare('update channel_requests set root_run_id = null where id = ?').run(messageId);
      leadAnswers = true;
    } else {
      const checks = allowed(() => checkRun(ctx, tx, input));
      if (!checks) continue;
      runId = insertRun(ctx, tx, input, checks);
      behind.push(runId);
    }
    directWorker(tx, runId, { requestId: messageId, name: agent.name, instruction: text });
  }
  moveBehind(ctx, tx, run, behind);
}
