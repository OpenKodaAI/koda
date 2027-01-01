import { expect, it, onTestFinished, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn } from './m4-fixture';
import * as policy from './m6-role-call';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

it('L04 §5.8, L21 AC 2: a session title on the composed Core charges exactly its own role', async () => {
  const selected = vi.spyOn(policy, 'buildRoleCalls');
  onTestFinished(() => {
    selected.mockRestore();
  });
  const t = await desktop();
  expect(selected).toHaveBeenCalledTimes(1);
  const roles = selected.mock.results[0]?.value;
  if (!roles) throw new Error('Role routing unavailable');
  const dispatch = vi.spyOn(roles, 'oneShot');
  onTestFinished(() => {
    dispatch.mockRestore();
  });
  const { agent } = await t.chat();
  const {
    value: { id: conversationId },
  } = await t.client.conversations.create({ kind: 'session', agentIds: [agent.id] });
  await t.load([turn([{ text: 'Answer' }]), turn([{ text: 'Safe crossings' }])]);
  const {
    value: { runId },
  } = await t.client.sessions.send({
    conversationId,
    text: 'Route for the trip',
    uploadIds: [],
    delivery: 'queue',
  });
  await t.waitForRun(runId);
  await expect
    .poll(() =>
      t.db.prepare('select title,title_source from conversations where id=?').get(conversationId),
    )
    .toMatchObject({ title: 'Safe crossings', title_source: 'auto' });
  expect(dispatch).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      purpose: 'title',
      attribution: expect.objectContaining({ runId, agentId: agent.id }),
    }),
    expect.objectContaining({ role: expect.objectContaining({ runtime: 'native' }) }),
  );
  expect(
    t.db
      .prepare(
        'select agent_id,root_run_id,purpose from usage_events where run_id=? order by rowid',
      )
      .all(runId),
  ).toEqual([
    { agent_id: agent.id, root_run_id: runId, purpose: 'chat' },
    { agent_id: agent.id, root_run_id: runId, purpose: 'title' },
  ]);
});
