import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ENDPOINT,
  createBrowser,
  senderOf,
  startPushServer,
  type Browser,
  type PushServer,
} from '../../../test/fixtures/m10-push-server';
import { createEventStore } from '../db';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { createDomainBus, FakeClock, realClock } from '../kernel';
import { createSystemGuardedFetch } from '../provider-net';
import { sealPush } from './push-cipher';
import { EVERY_MS, createPush } from './push';
import type { RemoteSecrets } from './ports';
import { deviceRig, peerOf } from './testing';

let t: MigratedTestDb;
let server: PushServer;
let guarded: ReturnType<typeof createSystemGuardedFetch>;
beforeEach(async () => {
  t = migratedTestDb();
  server = await startPushServer();
  guarded = createSystemGuardedFetch({
    clock: t.clock,
    ...server.network,
    testCa: server.network.testPreviewCa,
    sessionPorts: { forSession: () => Promise.resolve([]), all: () => Promise.resolve([]) },
    kodaPorts: { list: () => [] },
    mediaAllowlist: { source: () => null },
  });
});
afterEach(async () => {
  guarded.close();
  await server.close();
  t.close();
});

function vault(open = true) {
  const values = new Map<string, string>();
  const state = { open };
  const secrets: RemoteSecrets = {
    unlocked: () => state.open,
    onUnlocked: () => () => undefined,
    read: (name) => values.get(name),
    write: (name, value) => {
      values.set(name, value);
      return Promise.resolve('secret://sec_01JF0000000000000000000000');
    },
  };
  return { state, values, secrets };
}
const item = (n = 1) => ({
  itemId: `ibx_${n.toString()}`,
  titleKey: 'inbox.decision.tool',
  titleParams: { agent: 'Rune', title: 'rm -rf the thing' },
  href: '/inbox',
});

async function scene() {
  const keys = vault();
  const rig = deviceRig(t);
  const logger = { warn: () => undefined, error: () => undefined };
  const push = createPush({
    ...t,
    events: createEventStore(t),
    domainBus: createDomainBus(),
    logger: logger as never,
    random: (size) => new Uint8Array(randomBytes(size)),
    secrets: keys.secrets,
    devices: rig.devices,
    transport: guarded.push,
    enabled: () => true,
  });
  await push.prepare();
  async function phone(seed: number) {
    const { id } = rig.pair(peerOf(seed));
    const browser = createBrowser(`phone-${seed.toString()}`);
    await push.subscribe(id, browser.subscription);
    return { id, browser };
  }
  const read = (browser: Browser, at = -1) => {
    const one = server.pushed.filter(({ path }) => browser.subscription.endpoint.endsWith(path)).at(at); // prettier-ignore
    return one && (JSON.parse(browser.open(one.body).toString()) as unknown);
  };
  return { ...rig, keys, push, phone, read };
}
const rows = () =>
  t.db.conn
    .prepare('select device_id, endpoint, fail_count from remote_push_subscriptions')
    .all() as { device_id: string; endpoint: string; fail_count: number }[];
const later = () => new Promise<void>((resolve) => void realClock.setTimer(60, resolve));

describe('web push', () => {
  it('L24 AC 19: one push for each device that wants it, with the four fields and the name only', async () => {
    const { devices, push, phone, read, eventNames } = await scene();
    const one = await phone(1);
    const muted = await phone(2);
    devices.update({ id: muted.id, notifications: false });
    const revoked = await phone(3);
    devices.revoke(revoked.id, 'local-desktop');

    expect(await push.push(item())).toEqual({ delivered: 1 });
    expect(server.pushed).toHaveLength(1);
    expect(read(one.browser)).toEqual({
      itemId: 'ibx_1',
      titleKey: 'inbox.decision.tool',
      titleParams: { agent: 'Rune' },
      href: '/inbox',
    });
    const [first] = server.pushed;
    if (!first) throw new Error('no push');
    expect(first.headers).toMatchObject({ 'content-encoding': 'aes128gcm', ttl: '3600' });
    const { key, claims } = senderOf(first);
    expect(key).toBe(push.publicKey());
    expect(claims).toMatchObject({ aud: new URL(ENDPOINT).origin });
    expect(Number(claims.exp) * 1_000 - t.clock.now()).toBeLessThanOrEqual(86_400_000);
    expect(eventNames()).toContain('remote.push_sent');
    const stored = t.db.conn.prepare('select payload from events').pluck().all().join();
    expect(stored).not.toContain(ENDPOINT);
  });

  it('L24 AC 19: a second item within two minutes waits for the next push', async () => {
    const { push, phone, read } = await scene();
    const { browser } = await phone(1);
    await push.push(item(1));
    t.clock.advance(1_000);
    expect(await push.push(item(2))).toEqual({ delivered: 0 });
    expect(await push.push(item(3))).toEqual({ delivered: 0 });
    // Somebody answered this one before the two minutes were over.
    expect(await push.push(item(4), () => false)).toEqual({ delivered: 0 });
    t.clock.advance(EVERY_MS - 1_001);
    await later();
    expect(server.pushed).toHaveLength(1);
    t.clock.advance(1);
    await expect.poll(() => server.pushed.length).toBe(2);
    expect(read(browser)).toMatchObject({ itemId: 'ibx_3' });
    t.clock.advance(EVERY_MS * 3);
    await later();
    expect(server.pushed).toHaveLength(2);
  });

  it('R5312: a clock that was set back holds a push for two minutes and no longer', async () => {
    const { push, phone } = await scene();
    await phone(1);
    expect(await push.push(item(1))).toEqual({ delivered: 1 });
    if (!(t.clock instanceof FakeClock)) throw new Error('fake clock');
    t.clock.setWall(t.clock.now() - 86_400_000);
    expect(await push.push(item(2))).toEqual({ delivered: 0 });
    t.clock.advance(EVERY_MS);
    await expect.poll(() => server.pushed.length).toBe(2);
  });

  it('sends nothing that nobody waits for any more, and nothing after an end', async () => {
    const { devices, push, phone } = await scene();
    const { id } = await phone(1);
    await push.push(item(1));
    await push.push(item(2), () => false);
    t.clock.advance(EVERY_MS);
    await push.push(item(3), () => true);
    await expect.poll(() => server.pushed.length).toBe(2);
    await push.push(item(4));
    devices.update({ id, notifications: false });
    t.clock.advance(EVERY_MS);
    await later();
    expect(server.pushed).toHaveLength(2);
    push.stop();
    expect(await push.push(item(5))).toEqual({ delivered: 0 });
  });

  it.each([404, 410])('forgets a subscription that ended (%i)', async (status) => {
    const { push, phone } = await scene();
    await phone(1);
    server.status(status);
    expect(await push.push(item())).toEqual({ delivered: 0 });
    expect(rows()).toEqual([]);
  });

  it('R4794: a message with a long link fits one record and opens the list', async () => {
    const { push, phone, read } = await scene();
    const { browser } = await phone(1);
    expect(await push.push({ ...item(), href: `/integrations?mcp=${'a'.repeat(5_000)}` })).toEqual({
      delivered: 1,
    });
    expect(read(browser)).toMatchObject({ itemId: 'ibx_1', href: '/inbox' });
    expect(server.pushed[0]?.body.length).toBeLessThanOrEqual(4_096);
    // One that just fits goes as it is, also where a whole step of padding would not.
    t.clock.advance(EVERY_MS);
    const href = `/${'b'.repeat(3_850)}`;
    await push.push({ ...item(2), href });
    expect(read(browser)).toMatchObject({ itemId: 'ibx_2', href });
    expect(server.pushed[1]?.body.length).toBeLessThanOrEqual(4_096);
  });

  it('L24 AC 39: refuses each address and key that is not one, and stores nothing', async () => {
    const { push, pair } = await scene();
    const { id } = pair(peerOf(1));
    const good = createBrowser().subscription;
    const bytes = (text: string, size: number) =>
      Buffer.from(text, 'base64url').subarray(0, size).toString('base64url');
    const bad = [
      { endpoint: 'http://push.example/a' },
      { endpoint: 'https://push.example:8443/a' },
      { endpoint: 'https://user:word@push.example/a' },
      { endpoint: 'https://' },
      { endpoint: 'https://127.0.0.1/a' },
      { endpoint: 'https://10.0.0.5/a' },
      { endpoint: 'https://169.254.169.254/a' },
      { endpoint: 'https://[::1]/a' },
      { endpoint: 'https://inside.example/a' },
      { endpoint: 'https://here.example/a' },
      { p256dh: bytes(good.p256dh, 64) },
      { p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 9)]).toString('base64url') },
      { auth: bytes(good.auth, 15) },
    ];
    for (const lie of bad)
      await expect(push.subscribe(id, { ...good, ...lie }), JSON.stringify(lie)).rejects.toMatchObject({ code: 'remote.push_invalid' }); // prettier-ignore
    expect(rows()).toEqual([]);
    expect(server.connects).toEqual([]);
  });

  it('L24 AC 39: follows no redirect', async () => {
    const { push, phone } = await scene();
    await phone(1);
    server.respond((_req, res) => void res.writeHead(302, { location: `${ENDPOINT}x` }).end());
    expect(await push.push(item())).toEqual({ delivered: 0 });
    expect(server.pushed).toHaveLength(1);
    expect(rows()).toMatchObject([{ fail_count: 1 }]);
  });

  it('forgets an address that moved into the network of the person', async () => {
    const { push, phone } = await scene();
    const { id } = await phone(1);
    t.db.conn
      .prepare('update remote_push_subscriptions set endpoint = ? where device_id = ?')
      .run('https://inside.example/a', id);
    expect(await push.push(item())).toEqual({ delivered: 0 });
    expect(rows()).toEqual([]);
    expect(server.pushed).toEqual([]);
  });

  it('works around no locked vault', async () => {
    const { keys, push, phone } = await scene();
    expect(keys.values.has('vapid_private_key')).toBe(true);
    await phone(1);
    const locked = vault(false);
    const other = createPush({
      ...t,
      events: createEventStore(t),
      domainBus: createDomainBus(),
      logger: { warn: () => undefined } as never,
      random: (size) => new Uint8Array(randomBytes(size)),
      secrets: locked.secrets,
      devices: deviceRig(t).devices,
      transport: guarded.push,
      enabled: () => true,
    });
    await other.prepare();
    expect(locked.values.size).toBe(0);
    expect(other.publicKey()).toBeUndefined();
    expect(await other.push(item())).toEqual({ delivered: 0 });
    expect(server.pushed).toEqual([]);
    push.stop();
  });

  it('tests one device now, and that does not take the place of a real one', async () => {
    const { push, phone, read } = await scene();
    const { id, browser } = await phone(1);
    expect(await push.test(id)).toEqual({ delivered: true });
    expect(read(browser)).toMatchObject({ titleKey: 'inbox.push_test' });
    expect(await push.push(item())).toEqual({ delivered: 1 });
    await expect(push.test('dev_01JF0000000000000000000009')).rejects.toMatchObject({
      code: 'remote.device_not_found',
    });
    push.unsubscribe(id);
    expect(await push.test(id)).toEqual({ delivered: false });
  });
});

it('seals as the example of RFC 8291 does', () => {
  const bytes = (text: string) => Buffer.from(text, 'base64url');
  const sealed = sealPush(
    Buffer.from('When I grow up, I want to be a watermelon'),
    {
      p256dh: bytes(
        'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
      ),
      auth: bytes('BTBZMqHH6r4Tts7J_aSIgg'),
    },
    {
      secret: bytes('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'),
      salt: bytes('DGv6ra1nlYgDCS1FRnbzlw'),
    },
    1,
  );
  expect(sealed.toString('base64url')).toBe(
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
  );
});
