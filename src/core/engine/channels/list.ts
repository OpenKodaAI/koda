import { Buffer } from 'node:buffer';
import * as z from 'zod';
import type { Worker, WorkerState } from '@koda/contracts/entities/workers';
import { WORKERS_PAGE_MAX } from '@koda/contracts/rpc/channels';
import { KodaError } from '../../kernel';
import type { EngineCtx } from '../runs/context';
import { requireChat } from './members';
import type { WorkerRow } from './ports';
import { toWorker } from './worker-rows';

/** `workers.list` (L19 §3.1), newest first. The page continues after a run, not at an offset. */

const Cursor = z.int().positive();

function decode(cursor: string): number {
  const parsed = Cursor.safeParse(Number(Buffer.from(cursor, 'base64url').toString()));
  if (!parsed.success) throw new KodaError('rpc.invalid_input', { detail: 'cursor' });
  return parsed.data;
}

export function listWorkers(
  ctx: EngineCtx,
  input: {
    conversationId: string;
    state?: WorkerState | undefined;
    cursor?: string | undefined;
  },
): { items: Worker[]; nextCursor: string | null } {
  requireChat(ctx.db, input.conversationId);
  const rows = ctx.db.conn
    .prepare(
      `select w.*, r.queued_at, w.rowid as place from workers w join runs r on r.id = w.run_id
        where w.conversation_id = @conversation and (@state is null or w.state = @state)
          and (@before is null or w.rowid < @before)
        order by w.rowid desc limit @limit`,
    )
    .all({
      conversation: input.conversationId,
      state: input.state ?? null,
      before: input.cursor ? decode(input.cursor) : null,
      limit: WORKERS_PAGE_MAX + 1,
    }) as (WorkerRow & { queued_at: number; place: number })[];
  const page = rows.slice(0, WORKERS_PAGE_MAX);
  const last = page.at(-1);
  return {
    items: page.map(toWorker),
    nextCursor:
      last && rows.length > WORKERS_PAGE_MAX
        ? Buffer.from(String(last.place)).toString('base64url')
        : null,
  };
}
