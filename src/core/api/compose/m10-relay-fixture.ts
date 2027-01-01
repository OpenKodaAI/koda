import { createHmac } from 'node:crypto';
import { expect, onTestFinished } from 'vitest';
import { makeCanary } from '../../../../test/canaries';
import { freePort } from '../../../../test/fixtures/m10-remote-phone';
import { relayUrl, testRelay, type TestRelay } from '../../../../test/fixtures/m10-remote-relay';
import { POLL, type Desktop } from './m4-fixture';
import { devicesAt } from './m10-remote-fixture';

/** A composed Core whose way to the outside is a real relay on this computer (L24 §5.8). */

type Running = Pick<TestRelay, 'ca' | 'said' | 'close'>;

/** In the order of a person: the address, the room for the command line, the relay, the switch. */
export async function relayOf(
  t: Desktop,
  begin: (room: string, port: number) => Promise<Running> = (room, port) =>
    testRelay([room], port, t.clock),
) {
  const port = await freePort();
  const { remote } = t.client;
  const { value: set } = await remote.configure({ reach: 'relay', relayUrl: relayUrl(port) });
  expect(set.relay).toMatchObject({ url: relayUrl(port), state: 'off' });
  const room = set.relay?.roomId ?? '';
  const start = () => begin(room, port);
  let relay = await start();
  // It says goodbye before it cuts, and both ends of that are on this clock.
  const stop = async () => {
    const closed = relay.close();
    await new Promise((resolve) => setImmediate(resolve));
    t.clock.advance(500);
    await closed;
  };
  onTestFinished(stop);
  const { value: status } = await remote.enable({});
  expect(status).toMatchObject({ state: 'listening', relay: { state: 'attached' } });
  const state = async () => (await remote.status({})).relay?.state;
  return {
    room,
    ca: relay.ca,
    said: () => relay.said(),
    state,
    ...devicesAt(t, { port, origin: status.urls[0] ?? '', ca: relay.ca }),
    /** The relay is gone, and the Core knows it. */
    async away() {
      await stop();
      await expect.poll(state, POLL).not.toBe('attached');
    },
    async back() {
      relay = await start();
      await expect
        .poll(() => {
          t.clock.advance(1_000);
          return state();
        }, POLL)
        .toBe('attached');
    },
  };
}

/** An automation with a webhook, and the sender that knows its secret. */
export async function hookOn(t: Desktop, name = 'Rune') {
  const { automations } = t.client;
  const { agent } = await t.chat(name);
  const { value: made } = await automations.create({
    name: 'Hook',
    agentId: agent.id,
    prompt: 'Read',
    trigger: { kind: 'webhook' },
  } as never);
  t.dialogs.confirmed = true;
  const { value: key } = await automations.revealWebhookSecret({ id: made.id });
  const view = async () => (await automations.get({ id: made.id })).webhook;
  let serial = 0;
  return {
    id: made.id,
    view,
    path: async () => new URL((await view())?.url ?? '').pathname,
    sign(body: string) {
      const at = String(Math.floor(t.clock.now() / 1_000));
      const v1 = createHmac('sha256', key.secret).update(`${at}.${body}`).digest('hex');
      return {
        'content-type': 'application/json',
        'koda-signature': `t=${at},v1=${v1}`,
        'koda-delivery': `d${(serial += 1).toString()}`,
      };
    },
  };
}
/** A body that nobody but the Core may repeat. */
export const secretBody = () => {
  const canary = makeCanary();
  return { canary, body: JSON.stringify({ text: canary }) };
};
