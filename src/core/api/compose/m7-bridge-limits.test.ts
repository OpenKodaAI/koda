import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn } from './m4-fixture';
import { done } from './m4-proposal-fixture';
import { chatDesk, HOUR, pair, type VendorId } from './m7-bridge-fixture';

const server = () => startFakeProviderServer([...defaultRoutes]);
const desktop = desktopFixture(server);
const SLOW = 'You are sending messages too fast. Wait some time, then send your message again.';
const PAUSED = 'All agents are stopped now. Nobody will answer this message. Send it again later.';

async function desk(vendor: VendorId = 'telegram') {
  const d = await chatDesk(vendor, desktop);
  const { agent } = await d.t.chat('Rune');
  await d.bind(agent.id);
  await pair(d, '7');
  const calls = async () => (await d.t.calls()).length;
  return { d, agentId: agent.id, calls };
}

it('L18 AC 62: the 31st message of an hour is dropped, and the sender hears it once', async () => {
  const { d, calls } = await desk();
  await d.t.load(Array.from({ length: 31 }, () => done));
  for (let i = 1; i <= 30; i += 1) {
    await d.write('7', `Message ${i}`);
    await d.answered(i);
  }
  expect(d.dropped()).toEqual({});
  const answers = d.said().length;
  await d.write('7', 'Message 31');
  await d.write('7', 'Message 32');
  expect(d.dropped()).toEqual({ rate: 2 });
  expect(d.runs()).toHaveLength(30);
  expect(await calls()).toBe(30);
  expect(d.said().slice(answers)).toEqual([SLOW]);
  expect(d.events('bridge.message_dropped').at(-1)).toMatchObject({ reason: 'rate', count: 1 });

  d.t.clock.advance(HOUR + 1_000);
  await d.settle();
  await d.write('7', 'Message 33');
  await d.answered(31);
});

it('L18 AC 62: with the kill switch on nobody is answered, and each engagement says so once', async () => {
  const { d, agentId, calls } = await desk();
  await d.change(agentId, { permissions: { audience: 'anyone' } });
  await pair(d, '8', false);
  const before = d.said().length;
  const { guardrails } = d.t.client;
  await guardrails.engageKillSwitch({});
  for (const from of ['7', '7', '8', '7']) await d.write(from, 'Hello?');
  expect(d.dropped()).toEqual({ 'kill-switch': 4 });
  expect(d.said().slice(before)).toEqual([PAUSED, PAUSED]);
  await guardrails.releaseKillSwitch({ confirm: true });
  await d.settle();
  // Nothing that came meanwhile is done later.
  expect(d.runs()).toEqual([]);
  expect(await calls()).toBe(0);

  d.t.clock.advance(1_000);
  await guardrails.engageKillSwitch({});
  await d.write('7', 'And now?');
  expect(d.said().slice(before)).toEqual([PAUSED, PAUSED, PAUSED]);
});

it('L18 AC 62: a paused agent reads what waited once it goes on', async () => {
  const { d, agentId, calls } = await desk();
  const id = agentId as `agt_${string}`;
  await d.t.client.agents.pause({ id });
  await d.write('7', 'Are you there?');
  await d.until(() => d.runs()[0]?.status === 'held');
  expect(d.rows('select hold_reason from runs')).toEqual([{ hold_reason: 'agent-paused' }]);
  expect(await calls()).toBe(0);
  await d.t.load([turn([{ text: 'Yes.' }])]);
  await d.t.client.agents.resume({ id });
  d.t.clock.advance(5_000);
  await d.answered(1);
  expect(d.said().at(-1)).toBe('Yes.');
});

it('L18 AC 76: an only-me agent works for its owner alone, and the drawer says so', async () => {
  const { d, agentId, calls } = await desk();
  const start = (isOwner: boolean) =>
    d.t.client.bridge.startPairing({ accountId: d.accountId, isOwner });
  expect((await start(true)).value).not.toHaveProperty('hint');
  const { value } = await start(false);
  expect(value).toMatchObject({ hint: 'audience' });
  await d.write('8', `/pair ${value.code}`);
  await d.write('8', 'Hello?');
  expect(d.dropped()).toEqual({ audience: 1 });
  expect(d.events('bridge.message_dropped')).toEqual([
    { accountId: d.accountId, chatId: '8', reason: 'audience', count: 1, agentId },
  ]);
  expect(d.runs()).toEqual([]);
  expect(await calls()).toBe(0);
  expect((await d.inbox()).filter(({ variant }) => variant === 'external-runtime')).toEqual([]);
  expect((await d.view()).dropped).toEqual({ audience: 1 });
});

it('L18 AC 61, L16 AC 32: after a day WhatsApp takes a template, or the reply waits for the person', async () => {
  const { d, agentId } = await desk('whatsapp');
  if (d.peer.vendor !== 'whatsapp') throw new Error('vendor');
  const late = async (text: string) => {
    await d.t.client.agents.pause({ id: agentId as `agt_${string}` });
    await d.write('7', 'Tell me tomorrow');
    d.t.clock.advance(25 * HOUR);
    await d.settle();
    await d.t.load([turn([{ text }])]);
    await d.t.client.agents.resume({ id: agentId as `agt_${string}` });
    d.t.clock.advance(5_000);
  };
  const held = () => d.rows<{ state: string }>('select state from bridge_replies');
  const before = d.said().length;
  await late('The boats go at nine.');
  await d.until(() => held()[0]?.state === 'held');
  expect(d.said()).toHaveLength(before);
  const notices = async () => (await d.inbox()).filter(({ href }) => href === '/integrations');
  expect(await notices()).toHaveLength(1);

  // The template that the person picks in the drawer carries it.
  d.peer.templates = [
    {
      name: 'answer',
      language: 'en_US',
      status: 'APPROVED',
      components: [{ type: 'BODY', text: 'Your answer: {{1}}' }],
    },
  ];
  await d.t.client.bridge.setSettings({
    accountId: d.accountId,
    whatsappTemplate: { name: 'answer', language: 'en_US' },
  });
  await d.until(() => held().length === 0);
  expect(d.peer.sent.at(-1)?.json).toMatchObject({
    to: '7',
    type: 'template',
    template: {
      name: 'answer',
      language: { code: 'en_US' },
      components: [{ type: 'body', parameters: [{ type: 'text', text: 'The boats go at nine.' }] }],
    },
  });

  // The vendor says the same when it counts the hours in another way.
  await d.t.client.bridge.setSettings({ accountId: d.accountId, whatsappTemplate: null });
  d.peer.fail(() => Response.json({ error: { code: 131_047 } }, { status: 400 }));
  await d.t.load([turn([{ text: 'Words of the reply.' }])]);
  await d.write('7', 'And now?');
  await d.until(() => held()[0]?.state === 'held');
  await d.t.load([done]);
  // The person writes again: what waited goes first.
  await d.write('7', 'Hello?');
  await d.until(() => d.said().includes('Words of the reply.'));
});

it.each(['telegram', 'discord'] as const)('L18 AC 61: %s has no window', async (vendor) => {
  const { d, agentId } = await desk(vendor);
  await d.t.client.agents.pause({ id: agentId as `agt_${string}` });
  await d.write('7', 'Tell me later');
  d.t.clock.advance(25 * HOUR);
  await d.t.load([turn([{ text: 'Later.' }])]);
  await d.t.client.agents.resume({ id: agentId as `agt_${string}` });
  d.t.clock.advance(5_000);
  await d.until(() => d.said().includes('Later.'));
});
