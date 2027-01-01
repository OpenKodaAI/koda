import { expect, it } from 'vitest';
import { assertCanaryFreeSync, makeCanary } from '../../../../test/canaries';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn } from './m4-fixture';
import { connect, id, operation, peer } from './m5-slack-fixture';

it('L16 AC 34: Slack receives both preview flags only after the first reply taints the session', async () => {
  const marker = makeCanary();
  const { received } = peer(marker);
  const t = await desktopFixture(() => startFakeProviderServer([...defaultRoutes]))();
  const { agents, integrations, sessions, approvals } = t.client;
  const accountId = await connect(t.client, marker);
  const { agent, conversationId } = await t.chat();
  await agents.update({
    id: agent.id,
    rev: agent.rev,
    patch: { permissions: { canSendMessages: true } },
  });
  await integrations.setAgentAccess({ id, agentId: agent.id, access: 'write', askFirst: true });
  const name = id + '__' + operation;
  const first = { channel: 'C123', text: 'Review https://example.test/one' };
  const second = { channel: 'C123', text: 'Review https://example.test/two' };
  async function send(args: typeof first, tainted: boolean) {
    await t.load([turn([{ toolCall: { name, args } }]), turn([{ text: 'done' }])]);
    const {
      value: { runId },
    } = await sessions.send({
      conversationId,
      text: 'Send the link to the channel',
      delivery: 'queue',
      uploadIds: [],
    });
    await t.waitForRun(runId, 'waiting_approval');
    const session = t.db
      .prepare<[string], { id: string; state: string }>(
        `SELECT r.session_id AS id, COALESCE(t.state, 'clean') AS state FROM runs r
         LEFT JOIN session_taint t ON t.session_id=r.session_id WHERE r.id=?`,
      )
      .get(runId);
    if (!session?.id) throw new Error('Missing send session');
    expect(session.state === 'tainted').toBe(tainted);
    const pending = (await approvals.list({ state: 'pending' })).items.find(
      (a) => a.runId === runId,
    );
    if (!pending) throw new Error('Missing send approval');
    expect(received).toHaveLength(tainted ? 1 : 0);
    await approvals.answer({ approvalId: pending.id, answer: 'allow-once' });
    await t.waitForRun(runId);
    const { items } = await integrations.listActivity({ integrationId: id, accountId });
    expect(items.filter((item) => item.runId === runId)).toMatchObject([
      { accountId, agentId: agent.id, result: 'success' },
    ]);
    assertCanaryFreeSync({ markers: [marker], payloads: [await t.calls(), items] });
    return session.id;
  }
  const sessionId = await send(first, false);
  expect(await send(second, true)).toBe(sessionId);
  expect(received).toStrictEqual([first, { ...second, unfurl_links: false, unfurl_media: false }]);
});
