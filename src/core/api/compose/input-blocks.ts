import {
  MessageBlockSchema,
  type MessageBlockEntity,
} from '@koda/contracts/entities/message-blocks';
import type { WriteTx } from '../../db';
import type { EngineRuns } from '../../engine';
import { toIso } from '../../kernel';
import type { Kernel } from './types';

/** Closes the blocks of a run's questions that ended without an answer. */
export interface InputBlocks {
  close(tx: WriteTx, runId: string): void;
}

interface Row {
  message: string;
  at: number;
  raw: string;
  state: 'expired' | 'cancelled';
}

/** The block as it stays in the transcript: nothing to answer, and its time is over. */
function closed(block: MessageBlockEntity, state: Row['state'], now: number) {
  if (block.type !== 'form' && block.type !== 'decision') return undefined;
  const ends = block.expiresAt ? Math.min(now, Date.parse(block.expiresAt)) : now;
  return { ...block, closedReason: state, expiresAt: toIso(ends) };
}

/**
 * An `ask_user`, `request_decision` or `request_secret` question that expired or was cancelled says
 * so in its own block (L06 §5.11.1), so no screen keeps it as a request to answer. The rows of the
 * questions decide, not who closed them: the timer, the person, a new message, a stopped run and
 * the start after a crash all end here.
 */
export function createInputBlocks(
  k: Pick<Kernel, 'db' | 'clock'>,
  writer: Pick<EngineRuns['writer'], 'updateIn'>,
): InputBlocks {
  const open = k.db.conn.prepare<[string], Row>(
    `select m.id message, b.key at, b.value raw, coalesce(i.state, f.state) state
       from messages m
       join conversations c on c.id = m.conversation_id and c.deleted_at is null, json_each(m.blocks) b
       left join agent_inputs i on i.id = b.value->>'id'
       left join secure_forms f on f.id = b.value->>'id'
      where m.run_id = ? and m.status not in ('deleted', 'superseded')
        and b.value->>'type' in ('form', 'decision')
        and b.value->>'closedReason' is null and b.value->>'resolvedOptionId' is null
        and coalesce(b.value->>'submitted', 0) = 0
        and coalesce(i.state, f.state) in ('expired', 'cancelled')`,
  );
  return {
    close(tx, runId) {
      for (const row of open.all(runId)) {
        const block = MessageBlockSchema.safeParse(JSON.parse(row.raw)).data;
        const next = block && closed(block, row.state, k.clock.now());
        if (next) writer.updateIn(tx, row.message, row.at, next, 'system');
      }
    },
  };
}
