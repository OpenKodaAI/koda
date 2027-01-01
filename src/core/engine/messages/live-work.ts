import type { WriteTx } from '../../db';
import type { EngineCtx } from '../runs/context';
import type { Streaming } from './blocks';
import { grown, nextThought, thoughtRow } from './thought';
import type { WorkRows } from './work';

/** The reasoning and the open group of a reply that streams (L08 §9.1). */
export function createLiveWork(
  ctx: EngineCtx,
  open: ReadonlyMap<string, Streaming>,
  rows: WorkRows,
) {
  /** The thought of the model step ends with the next thing that the step does. */
  const endThought = (tx: WriteTx, messageId: string) => {
    const state = open.get(messageId);
    if (!state?.thought) return;
    const { id, text } = state.thought;
    rows.row(tx, messageId, thoughtRow(id, text, 'done'));
    tx.afterCommit(() => {
      if (state.thought?.id === id) state.thought = undefined;
    });
  };
  return {
    endThought,
    endGroup(tx: WriteTx, messageId: string) {
      endThought(tx, messageId);
      rows.next(tx, messageId);
      tx.afterCommit(() => {
        const state = open.get(messageId);
        if (state) state.group = false;
      });
    },
    think(state: Streaming, text: string) {
      if (text === '') return;
      if (!state.thought) {
        const { messageId } = state.live;
        ctx.db.write((tx) => {
          const thought = nextThought(tx, messageId);
          if (!thought) return;
          rows.row(tx, messageId, thoughtRow(thought.id, '', 'running'), { create: true });
          tx.afterCommit(() => {
            state.thought = thought;
          });
        });
      }
      if (state.thought) state.thought.text = grown(state.thought, text);
    },
    work: {
      ...rows,
      row(tx, messageId, call, options) {
        endThought(tx, messageId);
        rows.row(tx, messageId, call, options);
      },
    } satisfies WorkRows,
  };
}
