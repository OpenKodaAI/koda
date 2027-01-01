import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { reactTool, updatePlanTool } from './plan-react';
import { registered } from './spec';
import { fakeCtx, recordingEvents } from './testing';

let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

const MSG = 'msg_01J00000000000000000000001';

describe('update_plan and react (L08 §5.10)', () => {
  it('update_plan keeps one plan block per run, replaced in place', async () => {
    const tool = updatePlanTool();
    const ctx = fakeCtx();
    ctx.showBlock({ type: 'list', items: [{ id: 'x', title: 'x' }] });
    await tool.execute({ title: 'Plan', steps: [{ label: 'Read', status: 'active' }] }, ctx);
    await tool.execute(
      {
        title: 'Plan',
        steps: [
          { label: 'Read', status: 'done' },
          { label: 'Write', status: 'active' },
        ],
      },
      ctx,
    );
    expect(ctx.blocks).toHaveLength(2);
    expect(ctx.blocks[1]).toMatchObject({ type: 'plan', steps: [{ status: 'done' }, {}] });
    expect(registered(tool).parse({ title: 'P', steps: [] }).success).toBe(false);
  });

  it('react sets a reaction on a message of its own conversation only', async () => {
    const sink = recordingEvents();
    const tool = reactTool({
      db: t.db,
      events: sink,
      messages: { conversationOf: (id) => (id === MSG ? 'cnv_1' : 'cnv_2') },
    });
    await tool.execute({ message_id: MSG, emoji: '👍', on: true }, fakeCtx());
    expect(sink.events).toEqual([
      expect.objectContaining({
        type: 'reaction.set',
        principal: 'agent:agt_1',
        payload: { messageId: MSG, emoji: '👍', actor: 'agt_1', on: true },
      }),
    ]);
    await expect(
      tool.execute(
        { message_id: 'msg_01J00000000000000000000002', emoji: '👍', on: true },
        fakeCtx(),
      ),
    ).rejects.toMatchObject({ code: 'message.not_found' });
    const spec = registered(tool);
    expect(spec.parse({ message_id: MSG, emoji: '👍🏽', on: true }).success).toBe(true);
    expect(spec.parse({ message_id: MSG, emoji: 'ok', on: true }).success).toBe(false);
  });
});
