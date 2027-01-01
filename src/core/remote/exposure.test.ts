import { Server as NetServer } from 'node:net';
import { Server as TlsServer } from 'node:tls';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { REMOTE_REACHES } from '@koda/contracts/views/remote';
import { KodaError } from '../kernel';
import { settleOnClock } from '../kernel/testing';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { assertBind, bindsOf } from './addresses';
import { isLoopback } from './source';
import { ask, serverRig } from './testing-server';

let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => {
  vi.restoreAllMocks();
  t.close();
});

const origins = [
  null,
  'https://koda.example.org',
  'http://koda.example.org',
  'http://0.0.0.0:7319',
  'https://a.example/path',
  'nonsense',
];
const relays = [null, 'https://relay.example.org', 'ws://relay.example.org', 'http://10.0.0.1'];
const headers = [null, 'X-Client-IP', 'Host', 'a b'];
const hostnames = ['desk', '0.0.0.0', '', 'desk.local'];

it('L24 AC 1: no combination of settings listens beyond this computer without TLS', async () => {
  const opened: { address: string; tls: boolean }[] = [];
  const listen = vi.spyOn(NetServer.prototype, 'listen');
  let hostname = '';
  const rig = await serverRig(t, { values: { enabled: true }, hostname: () => hostname });
  listen.mockClear();
  const outcomes = new Set<string>();
  for (const reach of REMOTE_REACHES)
    for (const publicOrigin of origins)
      for (const relayUrl of relays)
        for (const tunnelClientHeader of headers)
          for (hostname of hostnames) {
            rig.values.enabled = false;
            await rig.remote.followSettings();
            Object.assign(rig.values, {
              enabled: true,
              reach,
              publicOrigin,
              relayUrl,
              tunnelClientHeader,
            });
            rig.asked.length = 0;
            listen.mockClear();
            // The way of a start of the Core and of a setting that somebody wrote directly.
            await rig.remote.followSettings();
            const servers = listen.mock.contexts as unknown[];
            rig.asked.forEach((address, at) =>
              opened.push({ address, tls: servers[at] instanceof TlsServer }),
            );
            const { state, error } = rig.remote.status();
            outcomes.add(`${reach} ${state} ${error?.key ?? ''}`);
            if (state !== 'listening') expect(rig.remote.status().urls).toEqual([]);
            // An outside address of this run is on 127.0.0.1, and it speaks no plain HTTP.
            if (rig.asked.includes('0.0.0.0') && state === 'listening')
              expect(await ask(rig.port, 'GET / HTTP/1.1\r\nHost: x\r\n\r\n')).not.toMatch(/^HTTP/);
          }
  expect(opened.filter(({ address, tls }) => !tls && !isLoopback(address))).toEqual([]);
  expect(opened.some(({ address }) => address === '0.0.0.0')).toBe(true);
  expect([...outcomes].sort()).toEqual(
    expect.arrayContaining([
      'lan error remote.invalid_origin',
      'lan listening ',
      'local error remote.tls_required',
      'local listening ',
      'relay error remote.relay_unreachable',
      'tailscale error remote.tailscale_unavailable',
      'tunnel error remote.tls_required',
      'tunnel listening ',
    ]),
  );
  await settleOnClock(t.clock, rig.remote.shutdown(), { horizonMs: 1_000 });
}, 120_000);

it('L24 AC 1: a bind without TLS outside this computer is refused where the socket opens', () => {
  for (const address of ['0.0.0.0', '::', '192.168.1.5', 'fe80::1', '::ffff:10.0.0.1', '', 'desk'])
    expect(() => assertBind({ address, tls: false }), address).toThrow(KodaError);
  for (const reach of REMOTE_REACHES)
    for (const bind of bindsOf(reach)) expect(() => assertBind(bind)).not.toThrow();
  expect(bindsOf('relay')).toEqual([]);
});

it('opens no socket and no timer, and makes no key, while it is off', async () => {
  const listen = vi.spyOn(NetServer.prototype, 'listen');
  const rig = await serverRig(t);
  listen.mockClear();
  await rig.remote.start();
  await rig.remote.networkChanged();
  await rig.remote.retry();
  rig.remote.resumed();
  await rig.remote.configure({ reach: 'lan', keepAwake: true }, 'local-desktop');
  expect(listen).not.toHaveBeenCalled();
  expect(rig.secrets.stored.size).toBe(0);
  expect(t.clock.nextDueIn()).toBeUndefined();
  expect(rig.remote.status()).toMatchObject({ state: 'off', enabled: false });
});
