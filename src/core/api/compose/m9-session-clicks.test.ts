import { afterAll, describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { sessionCores, started, type SessionCore } from './m9-session-fixture';

const { sessionCore, close } = sessionCores(() => startFakeProviderServer([...defaultRoutes]));
afterAll(close);

const refused = { code: 'approval.injected_input' };
const PHONE = 'device:dev_01JF0000000000000000000000';

/** A live session that clicked once, with a question open. Main knows the time of that click. */
async function clicked(main?: (at: number) => unknown) {
  const t = await sessionCore();
  const [actor] = await t.runs(1);
  if (!actor) throw new Error('no run');
  const { id } = await started(t, actor);
  let injectedAt = 0;
  await t.drive(
    t.computer.sessions.act(id, {
      class: 'pointer',
      name: 'left_click',
      params: { x: 9, y: 9 },
      run: async (step) => {
        await step.input.click(step.point({ x: 9, y: 9 }), 'left', 1);
        injectedAt = t.clock.now();
      },
    }),
  );
  t.desk.facts.answer = (method, params) => {
    if (method !== 'computer.wasInjected') return undefined;
    const { at } = params as { at: number };
    return main ? main(at) : { injected: Math.abs(at - injectedAt) <= 100 };
  };
  const approvalId = t.ask(actor.runId);
  return { t, id, approvalId, injectedAt };
}

const stateOf = async ({ client }: SessionCore, approvalId: string) =>
  (await client.approvals.get({ approvalId })).state;

describe('an answer while an agent has the screen (L23 §5.7)', () => {
  it('L23 AC 36: the click of the driver answers nothing, and the click of the person does', async () => {
    const { t, approvalId, injectedAt } = await clicked();
    for (const answer of ['allow-once', 'deny'] as const) {
      await expect(
        t.client.approvals.answer({ approvalId, answer, clickAt: injectedAt + 40 }),
      ).rejects.toMatchObject(refused);
      await expect(t.client.approvals.answer({ approvalId, answer })).rejects.toMatchObject(
        refused,
      );
    }
    expect(await stateOf(t, approvalId)).toBe('pending');
    const { value } = await t.client.approvals.answer({
      approvalId,
      answer: 'allow-once',
      clickAt: injectedAt + 500,
    });
    expect(value.state).toBe('answered');
  });

  it('L23 AC 36: an error of main and a main that says nothing refuse', async () => {
    let answer = (): unknown => {
      throw new Error('no driver');
    };
    const { t, approvalId } = await clicked(() => answer());
    const ask = () =>
      t.client.approvals.answer({ approvalId, answer: 'allow-once', clickAt: t.clock.now() });
    await expect(ask()).rejects.toMatchObject(refused);
    answer = () => ({});
    await expect(ask()).rejects.toMatchObject(refused);
    answer = () => new Promise(() => undefined);
    await expect(t.drive(ask())).rejects.toMatchObject(refused);
    expect(await stateOf(t, approvalId)).toBe('pending');
  });

  it('the last click of a session answers nothing after its end, and one second later all is as before', async () => {
    const { t, id, approvalId, injectedAt } = await clicked();
    await t.computer.sessions.end(id, 'completed');
    await expect(
      t.client.approvals.answer({ approvalId, answer: 'allow-once', clickAt: injectedAt }),
    ).rejects.toMatchObject(refused);
    t.clock.advance(1_001);
    t.desk.facts.answer = () => {
      throw new Error('asked without a session');
    };
    await t.client.approvals.answer({ approvalId, answer: 'allow-once' });
    expect(await stateOf(t, approvalId)).toBe('answered');
  });

  it('an answer from a phone needs no click at this computer', async () => {
    const { t, approvalId } = await clicked(() => ({ injected: true }));
    t.core.db.write((tx) =>
      tx.conn.prepare("UPDATE approvals SET answerable_by = 'any' WHERE id = ?").run(approvalId),
    );
    await t.as(PHONE).approvals.answer({ approvalId, answer: 'deny' });
    expect(await stateOf(t, approvalId)).toBe('answered');
  });
});
