import { expect, it } from 'vitest';
import { newKeyPair } from '@koda/noise';
import { RUN_FIXTURES } from '../../../../test/fixtures/runs';
import {
  ONE_LOOPBACK,
  connect,
  openSocket,
  random,
} from '../../../../test/fixtures/m10-remote-phone';
import { toThisComputer } from '../../../../test/fixtures/m10-remote-relay';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { POLL, desktopFixture, turn, type Desktop } from './m4-fixture';
import { relayOf } from './m10-relay-fixture';
import { EVERY } from './m10-trust-fixture';

/** Phone, relay and Core together (L24 §5.8): real sockets, real TLS, the real API behind them. */

const relayedDesktop = desktopFixture(
  () => startFakeProviderServer([...defaultRoutes]),
  undefined,
  undefined,
  undefined,
  () => ({ remote: { relayConnect: toThisComputer } }),
);
async function open() {
  const t = await relayedDesktop();
  return { t, relay: await relayOf(t) };
}
/** Time passes for the Core and the relay, with room for the answers of both in between. */
async function pass(t: Desktop, ms: number) {
  for (let left = ms; left > 0; left -= 1_000) {
    t.clock.advance(1_000);
    await new Promise((resolve) => setImmediate(resolve));
  }
}
async function question(t: Desktop) {
  const { conversationId } = await t.chat();
  await t.load(RUN_FIXTURES.writeNeedsApproval.turns);
  const { runId = '' } = (
    await t.client.sessions.send({
      conversationId,
      text: 'Go on',
      uploadIds: [],
      delivery: 'queue',
    })
  ).value;
  await t.waitForRun(runId, 'waiting_approval');
  const { items } = await t.client.approvals.list({ state: 'pending' });
  const found = items.find((one) => one.runId === runId);
  if (!found) throw new Error('no question');
  return { runId, approvalId: found.id };
}

it('L24 §5.8: a phone pairs over the relay, chats, and comes back after the relay was away', async () => {
  const { t, relay } = await open();
  const { client, key, phone } = await relay.device();
  const { conversationId } = await t.chat();
  await t.load([turn([{ text: 'Hello from home.' }])]);
  const { runId = '' } = (
    await client.sessions.send({ conversationId, text: 'Hi', uploadIds: [], delivery: 'queue' })
  ).value;
  expect(await t.terminalRun(runId)).toBe('completed');
  const { items } = await client.messages.list({ conversationId });
  expect(JSON.stringify(items)).toContain('Hello from home.');

  await relay.away();
  expect((await phone.ended).code).toBe(1012);
  await relay.back();
  const again = await relay.open(key);
  expect(await again.client.remote.status({})).toMatchObject({ reach: 'relay' });
});

it('L24 AC 23: who knows the room cannot be a device, and learns nothing of the Core', async () => {
  const { t, relay } = await open();
  await relay.pair();
  const stranger = newKeyPair(random);
  // Without the key of the Core there is no handshake at all.
  const guess = { ...relay.options(stranger), coreKey: newKeyPair(random).publicKey };
  expect(await connect(guess)).toEqual({ code: 4401, reason: '' });
  // With the key of the Core, from an old picture of a code, it is still nobody.
  expect(await connect(relay.options(stranger))).toEqual({ code: 4401, reason: '' });
  expect((await t.client.remote.devices.list({})).length).toBe(1);
  expect(await relay.state()).toBe('attached');
});

it.skipIf(ONE_LOOPBACK)(
  'L24 AC 35: strangers who come again and again do not keep a phone from an answer',
  async () => {
    const { t, relay } = await open();
    const { key } = await relay.pair(EVERY);
    const { runId, approvalId } = await question(t);
    let flooding = true;
    let strangers = 0;
    const flood = async () => {
      while (flooding) {
        const one = openSocket({ ...relay.options(key), from: '127.0.0.2' });
        if (await one.opened) strangers += 1;
        await one.ended;
      }
    };
    const all = Array.from({ length: 6 }, flood);
    await expect.poll(() => strangers, POLL).toBeGreaterThan(12);
    const { client, phone } = await relay.open(key);
    await client.approvals.answer({ approvalId, answer: 'allow-once' });
    const before = strangers;
    await expect.poll(() => strangers, POLL).toBeGreaterThan(before + 6);
    expect((await client.approvals.get({ approvalId })).state).not.toBe('pending');
    flooding = false;
    // One of them may still be on its way in, and its five seconds start when it is there.
    let gone = false;
    void Promise.all(all).then(() => (gone = true));
    while (!gone) await pass(t, 1_000);
    // The strangers are gone and the phone is not: the Core told the relay of it.
    expect((await client.remote.status({})).connections).toBe(1);
    phone.close();
    expect(await t.terminalRun(runId)).toBe('completed');
  },
  60_000,
);

it('L24 AC 35: a fifth phone is closed by the relay when the Core knows it', async () => {
  const { t, relay } = await open();
  const { key } = await relay.pair();
  const other = await relay.pair();
  const phones = [];
  for (const one of [key, key, other.key, other.key]) phones.push(await relay.open(one));
  for (const { client } of phones) await client.remote.status({});
  const fifth = await connect(relay.options(key));
  if (!('ws' in fifth)) throw new Error('refused before it said anything');
  fifth.say('{}');
  expect((await fifth.ended).code).toBe(4429);
  await pass(t, 6_000);
  for (const { client } of phones)
    expect(await client.remote.status({})).toMatchObject({ connections: 4 });
});

it('L24 AC 35: a phone whose digits are compared keeps its place for a minute', async () => {
  const { t, relay } = await open();
  const paired = await relay.pair(undefined, undefined, async (_client, phone) => {
    await pass(t, 60_000);
    expect(phone.ws.readyState).toBe(phone.ws.OPEN);
    // Another one that did not claim is a stranger, for the Core and for the relay.
    const other = openSocket({ ...relay.options(newKeyPair(random)) });
    expect(await other.opened).toBe(true);
    await pass(t, 6_000);
    expect((await other.ended).code).toBe(1012);
  });
  expect(paired.device.scopes).toEqual(['read', 'chat']);
});
