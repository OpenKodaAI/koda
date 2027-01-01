import { expect, it } from 'vitest';
import { makeCanary } from '../../../../test/canaries';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn } from './m4-fixture';
import { connect, id, operation, peer } from './m5-slack-fixture';

async function connected() {
  const marker = makeCanary();
  const slack = peer(marker);
  const t = await desktopFixture(() => startFakeProviderServer([...defaultRoutes]))();
  const accountId = await connect(t.client, marker);
  const status = async () =>
    (await t.client.integrations.get({ id })).accounts.find((row) => row.id === accountId);
  expect((await status())?.status).toBe('connected');
  return { t, slack, accountId, status };
}

it('L16 §4.1: a token that the vendor refuses expires its MCP account at the next check', async () => {
  const { t, slack, accountId, status } = await connected();
  slack.refuse();
  await t.client.integrations.checkAccount({ id, accountId });
  expect(await status()).toMatchObject({ status: 'expired' });
});

it('L16 §4.1: a token that the vendor refuses expires its MCP account at a call', async () => {
  const { t, slack, status } = await connected();
  const { agents, integrations, sessions, approvals } = t.client;
  const { agent, conversationId } = await t.chat();
  await agents.update({
    id: agent.id,
    rev: agent.rev,
    patch: { permissions: { canSendMessages: true } },
  });
  await integrations.setAgentAccess({ id, agentId: agent.id, access: 'write', askFirst: true });
  await t.load([
    turn([{ toolCall: { name: id + '__' + operation, args: { channel: 'C1', text: 'hi' } } }]),
    turn([{ text: 'done' }]),
  ]);
  const {
    value: { runId },
  } = await sessions.send({ conversationId, text: 'Send it', delivery: 'queue', uploadIds: [] });
  await t.waitForRun(runId, 'waiting_approval');
  slack.refuse();
  const [pending] = (await approvals.list({ state: 'pending' })).items;
  if (!pending) throw new Error('Missing send approval');
  await approvals.answer({ approvalId: pending.id, answer: 'allow-once' });
  await expect.poll(async () => (await status())?.status, { timeout: 5000 }).toBe('expired');
});
