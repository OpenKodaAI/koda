import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn } from './m4-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

it('L07 §5.10: plan is a one-run ceiling and waits outside an earlier model request', async () => {
  const t = await desktop();
  const { agent, conversationId } = await t.chat();
  const original = (await t.client.agents.get({ id: agent.id })).permissions.mode;
  const send = async (text: string) =>
    (await t.client.sessions.send({ conversationId, text, delivery: 'queue', uploadIds: [] })).value
      .runId;
  await t.load(['First', 'Plan', 'After'].map((text) => turn([{ text }])));
  const first = await send('Hello');
  const plan = await send('  /plan\nMap the delta');
  await t.waitForRun(first);
  await t.waitForRun(plan);
  const after = await send('Continue');
  await t.waitForRun(after);
  const mode = t.db.prepare('select permission_mode from runs where id=?').pluck();
  expect([first, plan, after].map((id) => mode.get(id))).toEqual([original, 'plan', original]);
  expect((await t.client.agents.get({ id: agent.id })).permissions.mode).toBe(original);
  const calls = await t.calls();
  const offered = (index: number) =>
    ((calls[index]?.['tools'] ?? []) as { name: string }[]).map((t) => t.name);
  expect(offered(1)).toContain('read_file');
  expect(offered(1)).not.toContain('write_file');
  expect(offered(2)).toContain('write_file');
  const prompts = calls.map((c) => JSON.stringify(c['prompt']));
  expect(prompts[0]).not.toContain('Map the delta');
  expect(prompts[1]).toContain('Map the delta');
  expect(prompts[1]).toContain('produce a plan and wait for the user');
  expect(prompts[2]).not.toContain('produce a plan and wait for the user');
});
