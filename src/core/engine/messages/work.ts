import type {
  MessageBlockEntity,
  ToolCallRowEntity,
} from '@koda/contracts/entities/message-blocks';
import { foldWork, WORK_ROWS } from '@koda/contracts/work-rows';
import { workBlocks, type WorkItem } from '../../tools';
import type { WriteTx } from '../../db';
import type { EngineCtx } from '../runs/context';
import type { BlockEffects, Streaming } from './blocks';
import { readMessage } from './rows';
import { thoughtRow } from './thought';

/**
 * The `work` blocks of a reply (L08 §9.1, L06 §5.11, R4835). A step adds one row when it starts and
 * changes that row in place. The rows of steps that follow each other are one block; text, every
 * other block and `WORK_ROWS` rows end it. All facts come from the stored blocks and steps, so a
 * restart changes nothing.
 */

type Work = Extract<MessageBlockEntity, { type: 'work' }>;
type Row = ToolCallRowEntity;

export interface WorkRows {
  /**
   * The row of a step. With `create` it is added when it is not there. `replaces` is a row that
   * stood for the same call before it had this id.
   */
  row(
    tx: WriteTx,
    messageId: string,
    call: Row,
    options?: { create?: boolean; replaces?: string | undefined },
  ): void;
  remove(tx: WriteTx, messageId: string, id: string): void;
  /** Another block follows: a group without a running row is done. */
  next(tx: WriteTx, messageId: string): void;
  /** The message ends: a thought that still runs was cut. */
  close(tx: WriteTx, messageId: string): void;
  /** The last block is the open group again, without the rows of the attempt that is taken back. */
  reopen(tx: WriteTx, messageId: string): void;
}

/** The step of a row: a second thought of one step has a suffix (`thought.ts`). */
const stepOf = (id: string) => id.split('.')[0] ?? id;

const hasRoom = (calls: readonly Row[]) => calls.length < WORK_ROWS;

/** When the steps of the rows began and ended. */
function timesOf(tx: WriteTx, calls: readonly Row[]) {
  const rows = tx.conn
    .prepare(
      `select s.id, case s.kind when 'model' then s.created_at else c.started_at end started,
         case s.kind when 'model' then s.ended_at else c.ended_at end ended
         from json_each(?) j join steps s on s.id = j.value left join tool_calls c on c.step_id = s.id`,
    )
    .all(JSON.stringify(calls.map(({ id }) => stepOf(id)))) as {
    id: string;
    started: number | null;
    ended: number | null;
  }[];
  return new Map(rows.map((row) => [row.id, row]));
}

export function createWorkRows(
  ctx: EngineCtx,
  open: ReadonlyMap<string, Streaming>,
  appendIn: BlockEffects['appendIn'],
): WorkRows {
  const read = (tx: WriteTx, messageId: string) => {
    const message = readMessage(tx, messageId);
    if (!message || message.status === 'deleted' || message.status === 'superseded') return;
    return { message, blocks: JSON.parse(message.blocks) as MessageBlockEntity[] };
  };

  function change(
    tx: WriteTx,
    { message, blocks }: NonNullable<ReturnType<typeof read>>,
    index: number,
    { call, removed }: { call?: Row; removed?: string },
    /** Whether the next step can still join; read from the message when it is not said. */
    joins?: boolean,
  ) {
    const before = blocks[index];
    if (before?.type !== 'work') return;
    const edit = { ...(call ? { call } : {}), ...(removed ? { removed } : {}) };
    const { status, durationSeconds } = before;
    const { calls } = foldWork(before, { ...edit, status, durationSeconds }) as Work;
    const active =
      calls.some((row) => row.status === 'running') ||
      (hasRoom(calls) &&
        (joins ??
          (index === blocks.length - 1 &&
            message.status === 'streaming' &&
            open.get(message.id)?.textOpen !== true)));
    const now = ctx.clock.now();
    const times = timesOf(tx, calls);
    const items = calls.map((row): WorkItem => {
      const time = times.get(stepOf(row.id));
      const endedAt = row.status === 'running' ? null : (time?.ended ?? now);
      return { type: 'row', row, startedAt: time?.started ?? null, endedAt };
    });
    const [group] = workBlocks(items, active, now);
    const next = active ? 'running' : 'done';
    const same = JSON.stringify(calls) === JSON.stringify(before.calls);
    if (same && next === status) return;
    ctx.log.append(tx, message.session_id, {
      type: 'message.work_updated',
      principal: 'system',
      runId: message.run_id,
      messageId: message.id,
      payload: {
        messageId: message.id,
        index,
        ...edit,
        status: next,
        // An answer that comes days later does not make the work longer.
        durationSeconds:
          status === 'done' && !active ? durationSeconds : (group?.durationSeconds ?? 0),
      },
    });
    if (!open.has(message.id)) ctx.touch(tx, message.conversation_id);
  }

  /** The open group of the message, or a new one. A full group ends like one before a text. */
  function add(tx: WriteTx, messageId: string, call: Row) {
    const now = read(tx, messageId);
    if (!now) return;
    const index = now.blocks.length - 1;
    const last = now.blocks[index];
    const state = open.get(messageId);
    if (last?.type === 'work' && hasRoom(last.calls) && state?.textOpen !== true)
      change(tx, now, index, { call });
    else
      appendIn(
        tx,
        messageId,
        {
          type: 'work',
          status: now.message.status === 'streaming' ? 'running' : 'done',
          durationSeconds: 0,
          calls: [call],
        },
        stepOf(call.id),
      );
    if (state)
      tx.afterCommit(() => {
        state.group = true;
      });
  }

  const holding = (blocks: readonly MessageBlockEntity[], id: string | undefined) =>
    blocks.findIndex(
      (block) => block.type === 'work' && block.calls.some((call) => call.id === id),
    );

  function settle(tx: WriteTx, messageId: string) {
    const now = read(tx, messageId);
    now?.blocks.forEach((block, index) => {
      if (block.type === 'work' && block.status === 'running') change(tx, now, index, {}, false);
    });
  }

  return {
    row(tx, messageId, call, { create = false, replaces } = {}) {
      const now = read(tx, messageId);
      if (!now) return;
      const own = holding(now.blocks, call.id);
      const other = holding(now.blocks, replaces);
      if (own >= 0) change(tx, now, own, { call });
      else if (other >= 0 && replaces) change(tx, now, other, { call, removed: replaces });
      else if (create) add(tx, messageId, call);
    },
    remove(tx, messageId, id) {
      const now = read(tx, messageId);
      const index = holding(now?.blocks ?? [], id);
      if (now && index >= 0) change(tx, now, index, { removed: id });
    },
    next: settle,
    close(tx, messageId) {
      for (const block of read(tx, messageId)?.blocks ?? []) {
        if (block.type !== 'work') continue;
        for (const row of block.calls)
          if (row.kind === 'think' && row.status === 'running')
            this.row(tx, messageId, thoughtRow(row.id, '', 'cancelled'));
      }
      settle(tx, messageId);
    },
    reopen(tx, messageId) {
      const stale = tx.conn
        .prepare(
          `select id from steps where message_id = @message and ord >= (select max(ord) from steps
             where message_id = @message and kind = 'model')`,
        )
        .pluck()
        .all({ message: messageId });
      let now = read(tx, messageId);
      const index = (now?.blocks.length ?? 0) - 1;
      const last = now?.blocks[index];
      if (last?.type !== 'work') return;
      for (const { id } of last.calls) {
        if (now && stale.includes(stepOf(id))) change(tx, now, index, { removed: id }, true);
        now = read(tx, messageId);
      }
      if (now) change(tx, now, index, {}, true);
    },
  };
}
