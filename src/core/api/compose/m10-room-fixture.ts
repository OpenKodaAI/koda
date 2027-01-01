import { expect, onTestFinished } from 'vitest';
import type { DeviceScope } from '@koda/contracts/procedure-meta';
import { connect, freePort, type Phone } from '../../../../test/fixtures/m10-remote-phone';
import { relayUrl, testRelay, toThisComputer } from '../../../../test/fixtures/m10-remote-relay';
import { optIn, type Pair } from './m10-autonomy-fixture';
import { devicesAt } from './m10-remote-fixture';

/** A host with a room of its own at a real relay on this computer (L24b §5.18.1). */

const remote = { relayConnect: toThisComputer };
/** Both Cores reach the relay of the test by its name. */
export const ROOMS = { desktop: { remote }, host: { overrides: { remote } } };

export const roomOf = async (h: Pair) =>
  (await h.t.client.hosts.autonomyStatus({ id: h.p.id })).room;

/** Polls while both clocks go on. */
export async function soon<T>(h: Pair, ask: () => Promise<T>, step = 500) {
  return expect.poll(
    () => {
      h.t.clock.advance(step);
      h.p.host.clock.advance(step);
      return ask();
    },
    { timeout: 8_000 },
  );
}

/** How the host or the relay ended this connection. */
export async function ended(h: Pair, phone: Phone): Promise<number | undefined> {
  let code: number | undefined;
  void phone.ended.then((end) => (code = end.code));
  await (await soon(h, () => Promise.resolve(code), 100)).toBeDefined();
  return code;
}

/** In the order of a person: the address, the switch, the room for the command line, the relay. */
export async function openRoom(h: Pair, options: object = {}) {
  const port = await freePort();
  await h.t.client.remote.configure({ relayUrl: relayUrl(port) });
  await optIn(h, { devicePath: true, ...options });
  const room = await roomOf(h);
  expect(room).toMatchObject({ attached: false });
  const id = room?.id ?? '';
  const relay = await testRelay([id], port, h.t.clock);
  onTestFinished(async () => {
    const closed = relay.close();
    await new Promise((resolve) => setImmediate(resolve));
    h.t.clock.advance(500);
    await closed;
  });
  await (await soon(h, () => roomOf(h))).toEqual({ id, attached: true });
  const origin = `${relayUrl(port)}/r/${id}/`;
  const at = devicesAt(h.t, { port, origin, ca: relay.ca, hostId: h.p.id });
  const claimed = h.t.db
    .prepare('select state from remote_pairings order by created_at desc, rowid desc limit 1')
    .pluck();
  return {
    ...at,
    id,
    relay,
    /** What the host says to a key once it is in its room. The relay alone answers with no code. */
    async refused(key: Parameters<typeof at.open>[0]) {
      let end: Awaited<ReturnType<typeof connect>> | undefined;
      await (
        await soon(h, async () => {
          end = await connect(at.options(key));
          return 'code' in end ? end.code : 'in';
        })
      ).not.toBe(0);
      if (end && 'code' in end) return end.code;
      if (!end) throw new Error('nothing was said');
      end.say('x');
      return ended(h, end);
    },
    /** Hours went by at once, so the host has to join the relay again before the phone comes back. */
    async again(key: Parameters<typeof at.open>[0]) {
      let opened: Awaited<ReturnType<typeof at.open>> | undefined;
      const attempt = async () => {
        opened = await at.open(key);
        await opened.client.approvals.list({});
      };
      await (
        await soon(
          h,
          () =>
            attempt().then(
              () => 'in',
              () => 'out',
            ),
          2_000,
        )
      ).toBe('in');
      if (!opened) throw new Error('nobody is in');
      return opened;
    },
    /** A phone that the person let in, connected. */
    async device(scopes: DeviceScope[] = ['read', 'approve']) {
      const one = await at.pair(scopes, undefined, async () => {
        await h.until(() => claimed.get()).toBe('claimed');
      });
      const opened = await at.open(one.key);
      // It is a device from its first message on.
      await opened.client.approvals.list({});
      return { ...one, ...opened };
    },
  };
}
