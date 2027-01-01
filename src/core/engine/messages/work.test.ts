import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  MessageBlockEntity,
  ToolCallRowEntity,
} from '@koda/contracts/entities/message-blocks';
import { foldWork, WORK_ROWS } from '@koda/contracts/work-rows';
import { migratedTestDb } from '../../db/testing';
import { createSessionsService } from '../runs/service';
import { engineHarness, type EngineHarness } from '../runs/testing';

type Row = ToolCallRowEntity;
type Work = Extract<MessageBlockEntity, { type: 'work' }>;

let h: EngineHarness;
let agentId: string;
let conversationId: string;
beforeEach(() => {
  h = engineHarness(migratedTestDb());
  ({ agentId, conversationId } = h.addAgent('Ada', { taskLimit: 8 }));
});
afterEach(() => h.close());

const row = (n: number, status: Row['status'] = 'done'): Row => ({
  id: `stp_${String(n)}`,
  kind: 'read',
  label: 'x',
  status,
});

function reply() {
  const { runId } = h.send(conversationId, 'question');
  const messageId = h.core.writer.startAgentMessage(runId, agentId);
  return {
    runId,
    messageId,
    put: (call: Row) =>
      h.db.write((tx) => h.core.writer.work.row(tx, messageId, call, { create: true })),
    blocks: () =>
      JSON.parse(
        h.db.conn
          .prepare('select blocks from messages where id = ?')
          .pluck()
          .get(messageId) as string,
      ) as MessageBlockEntity[],
    /** What a window that follows the reply has: the events in their order. */
    live() {
      const found: MessageBlockEntity[] = [];
      for (const { type, payload } of h.db.conn
        .prepare('select type, payload from session_events where message_id = ? order by seq')
        .all(messageId) as { type: string; payload: string }[]) {
        const change = JSON.parse(payload) as { index: number; block: MessageBlockEntity };
        const at = found[change.index];
        if (type === 'message.block_closed') found[change.index] = change.block;
        if (type === 'message.work_updated' && at)
          found[change.index] = foldWork(at, change as never);
      }
      return found;
    },
  };
}

/** `[rows, state]` of each group, or the type of another block. */
const outline = (blocks: readonly MessageBlockEntity[]) =>
  blocks.map((block) => (block.type === 'work' ? [block.calls.length, block.status] : block.type));

describe('a group of work that is full', () => {
  it('L08 §9.1: closes, and the next step opens another one', () => {
    const r = reply();
    for (let n = 0; n < WORK_ROWS - 1; n += 1) r.put(row(n));
    expect(outline(r.blocks())).toEqual([[WORK_ROWS - 1, 'running']]);
    // Two calls of one step: the first fills the group and still runs.
    r.put(row(WORK_ROWS - 1, 'running'));
    r.put(row(WORK_ROWS, 'running'));
    expect(outline(r.blocks())).toEqual([
      [WORK_ROWS, 'running'],
      [1, 'running'],
    ]);

    // Each row changes in its own group.
    r.put(row(WORK_ROWS - 1, 'failed'));
    r.put(row(WORK_ROWS));
    r.put(row(WORK_ROWS + 1));
    const blocks = r.blocks() as Work[];
    expect(outline(blocks)).toEqual([
      [WORK_ROWS, 'done'],
      [2, 'running'],
    ]);
    expect(blocks[0]?.calls.at(-1)).toEqual(row(WORK_ROWS - 1, 'failed'));
    expect(blocks[1]?.calls).toEqual([row(WORK_ROWS), row(WORK_ROWS + 1)]);

    h.core.writer.complete(r.messageId, 'complete');
    h.core.transitions.apply(r.runId, 'final', 'system');
    const stored = r.blocks();
    expect(outline(stored)).toEqual([
      [WORK_ROWS, 'done'],
      [2, 'done'],
    ]);
    expect(r.live()).toEqual(stored);
    createSessionsService(h.core, (id) => h.conversations.get(id)).rebuildProjection(undefined);
    expect(r.blocks()).toEqual(stored);
  });

  it('L08 §9.1: is done when its last row is, and stays so when a retry takes back the next group', () => {
    const r = reply();
    for (let n = 0; n < WORK_ROWS; n += 1) r.put(row(n));
    expect(outline(r.blocks())).toEqual([[WORK_ROWS, 'done']]);
    r.put(row(WORK_ROWS, 'running'));
    h.db.write((tx) => h.core.writer.discardAttempt(tx, r.messageId, 1));
    expect(outline(r.blocks())).toEqual([[WORK_ROWS, 'done']]);
    r.put(row(WORK_ROWS + 1, 'running'));
    expect(outline(r.blocks())).toEqual([
      [WORK_ROWS, 'done'],
      [1, 'running'],
    ]);
  });
});
