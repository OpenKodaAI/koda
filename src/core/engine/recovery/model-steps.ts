import * as z from 'zod';
import type { WriteTx } from '../../db';
import { OWN_RUNS_SQL } from '../mirror/rows';
import type { EngineCtx } from '../runs/context';

/**
 * L06 §6.1 step 5: the model steps of the dead Core. A model step still `running` becomes
 * `failed` (`run.interrupted`); a message it was streaming keeps its partial text: the open
 * block's last snapshot (§5.1, at most 500 ms behind) is closed as `message.block_closed`, the
 * snapshots are deleted, a thought that ran is cut and the message completes `stopped`. No message
 * of this Core streams at boot, so every `streaming` one was left open by the dead Core. A message
 * of a mirror goes on at its host, which says how it ends.
 */

const DiscardSchema = z.object({ fromIndex: z.number().int().min(0) });
const SnapshotSchema = z.object({
  index: z.number().int().min(0),
  block: z.record(z.string(), z.unknown()),
});

const OpenStepSchema = z.object({ id: z.string(), run_id: z.string(), session_id: z.string() });
const StreamingSchema = z.object({
  id: z.string(),
  session_id: z.string(),
  run_id: z.string().nullable(),
});

function closeModelSteps(ctx: EngineCtx, tx: WriteTx): string[] {
  const rows = z
    .array(OpenStepSchema)
    .parse(
      tx.conn
        .prepare(
          "select id, run_id, session_id from steps where kind = 'model' and status = 'running'",
        )
        .all(),
    );
  const now = ctx.clock.now();
  const update = tx.conn.prepare(
    `update steps set status = 'failed', error_code = 'run.interrupted', ended_at = ?,
       blocks_end = (select json_array_length(blocks) from messages where id = steps.message_id)
     where id = ?`,
  );
  for (const step of rows) {
    update.run(now, step.id);
    ctx.log.append(tx, step.session_id, {
      type: 'step.finished',
      principal: 'system',
      runId: step.run_id,
      stepId: step.id,
      payload: { stepId: step.id, status: 'failed' },
    });
  }
  return rows.map((r) => r.id);
}

/** The last snapshot of each block index that no `block_closed` follows. */
function openBlocks(tx: WriteTx, messageId: string): z.infer<typeof SnapshotSchema>[] {
  const rows = tx.conn
    .prepare(
      `select type, payload from session_events
        where message_id = ? and type in ('message.block_snapshot', 'message.block_closed', 'message.blocks_discarded')
        order by seq`,
    )
    .all(messageId) as { type: string; payload: string }[];
  const open = new Map<number, z.infer<typeof SnapshotSchema>>();
  for (const row of rows) {
    const payload: unknown = JSON.parse(row.payload);
    if (row.type === 'message.blocks_discarded') {
      const discard = DiscardSchema.safeParse(payload);
      if (!discard.success) continue;
      for (const index of open.keys()) if (index >= discard.data.fromIndex) open.delete(index);
      continue;
    }
    const parsed = SnapshotSchema.safeParse(payload);
    if (!parsed.success) continue;
    if (row.type === 'message.block_closed') open.delete(parsed.data.index);
    else open.set(parsed.data.index, parsed.data);
  }
  return [...open.values()].sort((a, b) => a.index - b.index);
}

function stopStreaming(ctx: EngineCtx, tx: WriteTx): string[] {
  const rows = z.array(StreamingSchema).parse(
    tx.conn
      .prepare(
        `select r.id, r.session_id, r.run_id from messages r
            where r.status = 'streaming' and ${OWN_RUNS_SQL}`,
      )
      .all(),
  );
  for (const message of rows) {
    for (const open of openBlocks(tx, message.id)) {
      ctx.log.append(tx, message.session_id, {
        type: 'message.block_closed',
        principal: 'system',
        runId: message.run_id,
        messageId: message.id,
        payload: { messageId: message.id, index: open.index, block: open.block },
      });
    }
    ctx.work.close(tx, message.id);
    ctx.log.deleteSnapshots(tx, message.id);
    ctx.log.append(tx, message.session_id, {
      type: 'message.completed',
      principal: 'system',
      runId: message.run_id,
      messageId: message.id,
      payload: { messageId: message.id, status: 'stopped' },
    });
    const conversation = tx.conn
      .prepare('select conversation_id from messages where id = ?')
      .pluck()
      .get(message.id) as string | undefined;
    if (conversation) ctx.touch(tx, conversation);
  }
  return rows.map((r) => r.id);
}

export function closeModelWork(ctx: EngineCtx, tx: WriteTx) {
  return { modelSteps: closeModelSteps(ctx, tx), stoppedMessages: stopStreaming(ctx, tx) };
}
