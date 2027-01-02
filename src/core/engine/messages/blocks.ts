import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import type { WriteTx } from '../../db';
import { KodaError, type CancelTimer } from '../../kernel';
import type { EngineCtx } from '../runs/context';
import type { OpenBlock } from '../streams/hub';
import { requireMessage } from './rows';
import type { Thought } from './thought';

export interface Streaming {
  live: OpenBlock;
  /** Index the next block gets. */
  nextIndex: number;
  /** A text block is open at `live.blockIndex`. */
  textOpen: boolean;
  /** Characters of the open block already in a snapshot. */
  snapshotted: number;
  timer: CancelTimer | undefined;
  /** Offsets of the live-only channels. */
  offsets: Map<string, number>;
  /** The last block is a group of work rows that the next step can join. */
  group: boolean;
  /** The reasoning that streams (`thought.ts`). */
  thought: Thought | undefined;
}

export interface BlockEffects {
  appendIn(tx: WriteTx, messageId: string, block: MessageBlockEntity, stepId?: string): number;
  updateIn(
    tx: WriteTx,
    messageId: string,
    index: number,
    block: MessageBlockEntity,
    by: string,
  ): void;
}

export function blockCount(tx: WriteTx, messageId: string) {
  const n = tx.conn
    .prepare('select json_array_length(blocks) from messages where id = ?')
    .pluck()
    .get(messageId);
  return typeof n === 'number' ? n : null;
}

function syncImages(
  ctx: EngineCtx,
  tx: WriteTx,
  message: string,
  index: number,
  block: MessageBlockEntity,
) {
  if (['images', 'cards', 'link', 'links', 'file', 'service'].includes(block.type))
    ctx.attachments?.renderImages?.(tx, message, index);
}

function writable(tx: WriteTx, messageId: string) {
  const row = requireMessage(tx, messageId);
  if (
    row.status === 'deleted' ||
    row.status === 'superseded' ||
    !tx.conn
      .prepare('select 1 from conversations where id=? and deleted_at is null')
      .get(row.conversation_id)
  )
    throw new KodaError('message.not_found', { params: { id: messageId } });
  return row;
}

export function createBlockWriter(
  ctx: EngineCtx,
  open: ReadonlyMap<string, Streaming>,
  /** Before a block that is not work: the group before it ends. */
  endGroup: (tx: WriteTx, messageId: string) => void,
) {
  const closing = new WeakMap<WriteTx, Set<Streaming>>();
  const appendClosedText = (tx: WriteTx, state: Streaming) => {
    ctx.log.append(tx, state.live.sessionId, {
      type: 'message.block_closed',
      principal: 'system',
      runId: state.live.runId,
      messageId: state.live.messageId,
      payload: {
        messageId: state.live.messageId,
        index: state.live.blockIndex,
        block: { type: 'text', markdown: state.live.text },
      },
    });
  };

  function closeText(tx: WriteTx, state: Streaming) {
    if (!state.textOpen) return;
    // Several owner records can append in one transaction. On rollback the timer and live
    // text must still belong to the open block, including any unpersisted suffix.
    const closed = closing.get(tx) ?? new Set<Streaming>();
    if (closed.has(state)) return;
    appendClosedText(tx, state);
    closed.add(state);
    closing.set(tx, closed);
    tx.afterCommit(() => {
      state.timer?.();
      state.timer = undefined;
      state.textOpen = false;
      state.nextIndex = state.live.blockIndex + 1;
      state.snapshotted = 0;
      state.live.text = '';
    });
  }

  const appendIn: BlockEffects['appendIn'] = (tx, messageId, block, stepId) => {
    const row = writable(tx, messageId);
    const state = open.get(messageId);
    if (block.type !== 'work') endGroup(tx, messageId);
    if (state) closeText(tx, state);
    const index = blockCount(tx, messageId);
    if (index === null) throw new KodaError('message.not_found', { params: { id: messageId } });
    ctx.log.append(tx, row.session_id, {
      type: 'message.block_closed',
      principal: 'system',
      runId: row.run_id,
      stepId: stepId ?? null,
      messageId,
      payload: { messageId, index, block },
    });
    syncImages(ctx, tx, messageId, index, block);
    if (state) {
      // A tool can add a card after its model step closed, before the next model call.
      // Keep that card in the same span even after another model step has started.
      tx.conn
        .prepare(
          `update steps set blocks_end = ? where blocks_end is not null and id = (
             select id from steps where run_id = ? and message_id = ? and kind = 'model'
             order by ord desc limit 1
           )`,
        )
        .run(index + 1, row.run_id, messageId);
      tx.afterCommit(() => {
        state.nextIndex = index + 1;
      });
    } else ctx.touch(tx, row.conversation_id);
    return index;
  };

  const updateIn: BlockEffects['updateIn'] = (tx, messageId, index, block, by) => {
    const row = writable(tx, messageId);
    if (
      !Number.isSafeInteger(index) ||
      index < 0 ||
      tx.conn
        .prepare('select json_extract(?,?)')
        .pluck()
        .get(row.blocks, '$[' + index + '].type') !== block.type
    )
      throw new KodaError('message.not_found', { params: { id: messageId } });
    ctx.log.append(tx, row.session_id, {
      type: 'message.block_updated',
      principal: 'system',
      runId: row.run_id,
      messageId,
      payload: { messageId, index, block, by },
    });
    syncImages(ctx, tx, messageId, index, block);
    if (!open.has(messageId)) ctx.touch(tx, row.conversation_id);
  };
  return { appendIn, updateIn, closeText };
}
