import { isId } from '@koda/contracts/ids';
import { blockCount, createBlockWriter, type Streaming, type BlockEffects } from './blocks';
import { KodaError } from '../../kernel';
import type { WriteTx } from '../../db';
import type { EngineCtx } from '../runs/context';
import type { MessageWriter } from '../runs/ports';
import { requireRun } from '../runs/rows';
import type { OpenBlock } from '../streams/hub';
import { supersedeRetried } from './failed';
import { createLiveWork } from './live-work';
import { createWorkRows, type WorkRows } from './work';
import { TEXT_BLOCK_CHARS, appendMessage, nextOrd } from './append';

/**
 * Streaming persistence (L06 §5.1, §5.15). Deltas go to the live hub only; the open text block is
 * persisted as `message.block_snapshot` every 500 ms of streaming or every 8 KB of new text, and as
 * `message.block_closed` when it ends. `complete` deletes the message's snapshots in the same
 * transaction as `message.completed`, leaving one `block_closed` per block.
 */

export const SNAPSHOT_MS = 500;
export const SNAPSHOT_BYTES = 8 * 1024;

export function createMessageWriter(ctx: EngineCtx): MessageWriter &
  BlockEffects & {
    /** Completes every streaming message of the run (stop, failure). */
    completeRun(runId: string, status: 'stopped' | 'failed' | 'steered', tx?: WriteTx): void;
    work: WorkRows;
  } {
  const open = new Map<string, Streaming>();

  const must = (messageId: string): Streaming => {
    const state = open.get(messageId);
    if (!state) throw new KodaError('message.not_found', { params: { id: messageId } });
    return state;
  };

  const snapshot = (state: Streaming) => {
    state.timer?.();
    state.timer = undefined;
    if (!state.textOpen || state.snapshotted === state.live.text.length) return;
    ctx.db.write((tx) => {
      ctx.log.append(tx, state.live.sessionId, {
        type: 'message.block_snapshot',
        principal: 'system',
        runId: state.live.runId,
        messageId: state.live.messageId,
        payload: {
          messageId: state.live.messageId,
          index: state.live.blockIndex,
          block: { type: 'text', markdown: state.live.text },
        },
      });
    });
    state.snapshotted = state.live.text.length;
  };

  const { closeText, appendIn, updateIn } = createBlockWriter(ctx, open, (tx, messageId) =>
    liveWork.endGroup(tx, messageId),
  );
  const rows = createWorkRows(ctx, open, appendIn);
  const liveWork = createLiveWork(ctx, open, rows);
  const { endThought, endGroup } = liveWork;

  const finish = (tx: WriteTx, messageId: string, status: string) => {
    const state = open.get(messageId);
    if (!state) return;
    if (status !== 'stopped' && status !== 'failed') endThought(tx, messageId);
    closeText(tx, state);
    if (status === 'complete' && state.live.runId && ctx.citations) {
      const answer = tx.conn
        .prepare(
          `SELECT json_extract(b.value, '$.markdown')
         FROM messages m, json_each(m.blocks) b
         WHERE m.id = ? AND json_extract(b.value, '$.type') = 'text' ORDER BY b.key`,
        )
        .pluck()
        .all(messageId)
        .join('\n');
      const sources = ctx.citations(state.live.runId, answer);
      if (sources) appendIn(tx, messageId, sources);
    }
    rows.close(tx, messageId);
    ctx.log.deleteSnapshots(tx, messageId);
    ctx.log.append(tx, state.live.sessionId, {
      type: 'message.completed',
      principal: 'system',
      runId: state.live.runId,
      messageId,
      payload: { messageId, status },
    });
    // The conversation's preview changed, and search re-reads its messages (L25, S2).
    const conversation = tx.conn
      .prepare('select conversation_id from messages where id = ?')
      .pluck()
      .get(messageId) as string | undefined;
    if (conversation) ctx.touch(tx, conversation);
    // A stop may belong to a larger write. On rollback the existing stream must still be usable.
    tx.afterCommit(() => {
      state.timer?.();
      open.delete(messageId);
      ctx.hub.close(messageId);
    });
  };

  return {
    work: liveWork.work,
    startAgentMessage(runId, agentId) {
      if (!isId('agt', agentId))
        throw new KodaError('agent.not_found', { params: { id: agentId } });
      return ctx.db.write((tx) => {
        const run = requireRun(tx, runId);
        const messageId = ctx.ids.next('msg');
        appendMessage(
          ctx.log,
          tx,
          run.session_id,
          {
            messageId,
            ord: nextOrd(tx, run.conversation_id),
            author: { kind: 'agent', agentId },
            blocks: [],
            runId,
          },
          'system',
        );
        supersedeRetried(ctx, tx, run, messageId);
        const live: OpenBlock = {
          messageId,
          sessionId: run.session_id,
          conversationId: run.conversation_id,
          runId,
          agentId,
          blockIndex: 0,
          text: '',
        };
        open.set(messageId, {
          live,
          nextIndex: 0,
          textOpen: false,
          snapshotted: 0,
          timer: undefined,
          offsets: new Map(),
          group: false,
          thought: undefined,
        });
        tx.afterCommit(() => ctx.hub.open(live));
        return messageId;
      });
    },

    delta(messageId, channel, text) {
      const state = must(messageId);
      const { live } = state;
      if (channel === 'reasoning') liveWork.think(state, text);
      else if (channel === 'text' && text !== '' && (state.group || state.thought))
        ctx.db.write((tx) => endGroup(tx, messageId));
      const afterSeq = ctx.log.lastSeq(live.sessionId);
      if (channel !== 'text') {
        const offset = state.offsets.get(channel) ?? 0;
        state.offsets.set(channel, offset + text.length);
        ctx.hub.delta(live.conversationId, {
          kind: 'delta',
          messageId: live.messageId,
          blockIndex: state.textOpen ? live.blockIndex : state.nextIndex,
          channel,
          offset,
          text,
          afterSeq,
        });
        return;
      }
      let rest = text;
      while (rest.length > 0) {
        if (!state.textOpen) {
          state.textOpen = true;
          live.blockIndex = state.nextIndex;
          live.text = '';
        }
        const room = TEXT_BLOCK_CHARS - live.text.length;
        const piece = rest.slice(0, room);
        rest = rest.slice(piece.length);
        const offset = live.text.length;
        live.text += piece;
        ctx.hub.delta(live.conversationId, {
          kind: 'delta',
          messageId: live.messageId,
          blockIndex: live.blockIndex,
          channel: 'text',
          offset,
          text: piece,
          afterSeq,
        });
        if (live.text.length >= TEXT_BLOCK_CHARS) {
          ctx.db.write((tx) => closeText(tx, state));
        } else if (
          Buffer.byteLength(live.text.slice(state.snapshotted), 'utf8') >= SNAPSHOT_BYTES
        ) {
          snapshot(state);
        } else {
          state.timer ??= ctx.clock.setTimer(SNAPSHOT_MS, () => {
            state.timer = undefined;
            snapshot(state);
          });
        }
      }
    },

    appendIn,
    updateIn,
    appendBlock(messageId, block) {
      must(messageId);
      return ctx.db.write((tx) => appendIn(tx, messageId, block));
    },

    updateBlock(messageId, index, block, by) {
      ctx.db.write((tx) => updateIn(tx, messageId, index, block, by));
    },

    discardAttempt(tx, messageId, fromIndex) {
      const state = must(messageId);
      const { live } = state;
      ctx.log.deleteSnapshots(tx, messageId);
      tx.afterCommit(() => {
        state.timer?.();
        state.timer = undefined;
        state.snapshotted = 0;
        state.textOpen = false;
        state.nextIndex = fromIndex;
        state.offsets.clear();
        state.thought = undefined;
        live.blockIndex = fromIndex;
        live.text = '';
      });
      ctx.log.append(tx, live.sessionId, {
        type: 'message.blocks_discarded',
        principal: 'system',
        runId: live.runId,
        messageId,
        payload: { messageId, fromIndex, reason: 'retry' },
      });
      ctx.attachments?.discardImages?.(tx, messageId, fromIndex);
      rows.reopen(tx, messageId);
    },

    endStep(tx, messageId) {
      const state = open.get(messageId);
      if (state) {
        endThought(tx, messageId);
        closeText(tx, state);
      }
      // A stopped run may have closed the message before the provider unwinds.
      return blockCount(tx, messageId);
    },

    complete(messageId, status) {
      must(messageId);
      ctx.db.write((tx) => finish(tx, messageId, status));
    },

    completeRun(runId, status, tx) {
      const ids = [...open.values()]
        .filter((state) => state.live.runId === runId)
        .map((state) => state.live.messageId);
      if (ids.length === 0) return;
      ctx.inTx(tx, (inner) => {
        for (const id of ids) finish(inner, id, status);
      });
    },
  };
}
