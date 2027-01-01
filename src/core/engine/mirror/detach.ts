import type { WriteTx } from '../../db';
import type { EngineCtx } from '../runs/context';
import { NON_TERMINAL_SQL, type RunRow } from '../runs/rows';
import { readMirror } from './rows';
import { moveMirrored } from './state';
import { publishPending } from './view';

/**
 * Cuts a mirror from its host for good (L24b §4.5): the rows stay, no page is applied any more, and
 * the log is this Core's again. Its runs end here, because nothing will say how they ended there.
 */
export function detachMirror(ctx: EngineCtx, tx: WriteTx, sessionId: string, code: string) {
  const mirror = readMirror(tx, sessionId);
  if (!mirror || mirror.sync_state === 'detached') return [];
  tx.conn.prepare("update sessions set sync_state = 'detached' where id = ?").run(sessionId);
  const open = tx.conn
    .prepare("select id, run_id from messages where session_id = ? and status = 'streaming'")
    .all(sessionId) as { id: string; run_id: string | null }[];
  for (const message of open) {
    ctx.log.deleteSnapshots(tx, message.id);
    ctx.log.append(tx, sessionId, {
      type: 'message.completed',
      principal: 'system',
      messageId: message.id,
      ...(message.run_id ? { runId: message.run_id } : {}),
      payload: { messageId: message.id, status: 'stopped' },
    });
  }
  const runs = tx.conn
    .prepare(`select * from runs where session_id = ? and status in ${NON_TERMINAL_SQL}`)
    .all(sessionId) as RunRow[];
  for (const run of runs) {
    ctx.log.append(tx, sessionId, {
      type: 'run.state_changed',
      principal: 'system',
      runId: run.id,
      payload: { runId: run.id, from: run.status, to: 'cancelled', errorCode: code },
    });
    moveMirrored(ctx, tx, run, {
      to: 'cancelled',
      errorCode: code,
      at: ctx.clock.now(),
      principal: 'system',
    });
  }
  ctx.touch(tx, mirror.conversation_id);
  publishPending(ctx, tx, sessionId);
  return runs.map((run) => run.id);
}
