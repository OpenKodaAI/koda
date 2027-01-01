import { createServer, type Server } from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startFakeSsh, type FakeSsh, type FakeSshOptions } from '../../../../test/fake-ssh';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { isKodaError, KodaError } from '../../kernel';
import { hostRig, type HostRig } from '../registry/testing';
import { createHostForwards, type HostForwardService } from '.';

const ME = 'local-desktop' as const;
let t: MigratedTestDb;
let rig: HostRig;
let fake: FakeSsh;
let web: Server;
let id: string;
let forwards: HostForwardService;
/** Where a port of the host leads in this test, because both have one loopback. */
let there: Map<string, { host: string; port: number }>;
let served = true;
const closers: (() => Promise<unknown> | void)[] = [];

const portOf = (server: { address(): unknown }) => (server.address() as AddressInfo).port;
async function listen<T extends Server | ReturnType<typeof createNetServer>>(
  server: T,
): Promise<T> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => new Promise((resolve) => server.close(resolve)));
  return server;
}
/** A port that nobody has now. */
async function freePort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = portOf(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}
/** A port of the host with the small web server behind it. */
async function remotePort(host = '127.0.0.1'): Promise<number> {
  const port = await freePort();
  there.set(`${host}:${port.toString()}`, { host: '127.0.0.1', port: portOf(web) });
  return port;
}
const get = async (url: string) => {
  const { request } = await import('node:http');
  return new Promise<string>((resolve, reject) => {
    request(url, { agent: false }, (answer) => void text(answer).then(resolve, reject))
      .on('error', reject)
      .end();
  });
};
const codeOf = (work: Promise<unknown>) =>
  work.then(
    () => 'ok',
    (error: unknown) => (isKodaError(error) ? error.code : String(error)),
  );
const build = () =>
  createHostForwards({
    ...t,
    events: rig.events,
    domainBus: rig.domainBus,
    links: rig.links,
    check(host) {
      if (!served || !rig.rows.find(host)) throw new KodaError('host.not_found');
    },
    serves: () => served,
    detected: () => [{ port: 1, label: 'other' }],
  });
async function start(options: Partial<FakeSshOptions> = {}) {
  fake = await startFakeSsh({
    users: rig.users,
    route: (host, port) => there.get(`${host}:${port.toString()}`) ?? { host, port },
    ...options,
  });
  closers.push(() => fake.close());
  id = rig.add('box', { address: fake.host, port: fake.port });
  rig.trust(id, fake);
}
const online = () =>
  expect
    .poll(() => {
      if (rig.links.status(id).state === 'backoff') t.clock.advance(60_000);
      return rig.links.status(id).state;
    })
    .toBe('online');
const states = () => forwards.list(id).map(({ state }) => state);

beforeEach(async () => {
  t = migratedTestDb();
  rig = hostRig(t);
  there = new Map();
  served = true;
  web = await listen(createServer((request, answer) => answer.end(`ahoy ${request.url ?? ''}`)));
  await start();
  forwards = build();
});
afterEach(async () => {
  forwards.stop();
  rig.links.stop();
  for (const close of closers.splice(0).reverse()) await close();
  t.close();
});

describe('the ports of a host on this computer', () => {
  it('L24b AC 17: opens one on 127.0.0.1 with the same number, and tells about it', async () => {
    const port = await remotePort();
    const view = await forwards.open({ hostId: id, remotePort: port, by: ME });
    expect(view).toMatchObject({
      hostId: id,
      remoteHost: '127.0.0.1',
      remotePort: port,
      localPort: port,
      localUrl: `http://127.0.0.1:${port.toString()}`,
      state: 'open',
    });
    expect(await get(`${view.localUrl}/one`)).toBe('ahoy /one');
    expect(await get(`${view.localUrl}/two`)).toBe('ahoy /two');
    expect(forwards.list()).toEqual([view]);
    expect(forwards.all()).toMatchObject([{ hostId: id, localPort: port, owner: 'user' }]);
    // The same one again, also at the same time.
    const again = { hostId: id, remotePort: port, by: ME };
    expect(await Promise.all([forwards.open(again), forwards.open(again)])).toEqual([view, view]);
    expect(rig.told('host.forward_opened')).toEqual([
      expect.objectContaining({ hostId: id, remotePort: port, loopback: true }),
    ]);
    forwards.close(view.id, ME);
    forwards.close(view.id, ME);
    expect(forwards.list()).toEqual([]);
    await expect(get(view.localUrl)).rejects.toThrow();
    expect(rig.told('host.forward_closed')).toHaveLength(1);
  });

  it('takes a free port when somebody here has the number', async () => {
    // The web server of this test listens here too, as a program of the user would.
    const port = portOf(web);
    const view = await forwards.open({ hostId: id, remotePort: port, by: ME });
    expect(view.localPort).not.toBe(port);
    expect(await get(view.localUrl)).toBe('ahoy /');
    const exact = { hostId: id, remotePort: port, exact: true, owner: 'sign-in' } as const;
    expect(await codeOf(forwards.lend(exact))).toBe('host.local_port_unavailable');
  });

  it('finds a server that listens on ::1 only, and refuses what is no address', async () => {
    const port = await remotePort('::1');
    there.set(`127.0.0.1:${port.toString()}`, { host: '127.0.0.1', port: await freePort() });
    const view = await forwards.open({ hostId: id, remotePort: port, by: ME });
    expect(await get(view.localUrl)).toBe('ahoy /');
    for (const remoteHost of ['-oProxy', 'a..b', '[::1', 'x:y'])
      expect(
        await codeOf(forwards.open({ hostId: id, remotePort: port, remoteHost, by: ME })),
      ).toBe('host.invalid');
    served = false;
    expect(await codeOf(forwards.open({ hostId: id, remotePort: port, by: ME }))).toBe(
      'host.not_found',
    );
  });

  it('L24b §5.9: closes with the link and opens again with the next one', async () => {
    const [one, two] = [await remotePort(), await remotePort()];
    const view = await forwards.open({ hostId: id, remotePort: one, by: ME });
    const other = await forwards.open({ hostId: id, remotePort: two, by: ME });
    fake.link.cut({ refuse: true });
    await expect.poll(states).toEqual(['closed', 'closed']);
    expect(forwards.all()).toEqual([]);
    await expect(get(view.localUrl)).rejects.toThrow();
    // What the user closed while the host was away stays closed.
    forwards.close(other.id, ME);
    fake.link.restore();
    await online();
    await expect.poll(states).toEqual(['open']);
    expect(forwards.list(id)).toEqual([view]);
    expect(await get(view.localUrl)).toBe('ahoy /');
    // The link is wanted for as long as the port is open.
    t.clock.advance(24 * 3_600_000);
    expect(rig.links.status(id).state).toBe('online');
    forwards.close(view.id, ME);
    t.clock.advance(24 * 3_600_000);
    expect(rig.links.status(id).state).toBe('idle');
  });

  it('comes back after a restart with the next connection, and goes with its host', async () => {
    const port = await remotePort();
    const view = await forwards.open({ hostId: id, remotePort: port, by: ME });
    forwards.stop();
    rig.restart();
    forwards = build();
    expect(forwards.list()).toEqual([{ ...view, state: 'closed' }]);
    expect(rig.links.status(id).state).toBe('idle');
    await rig.links.need(id);
    await expect.poll(states).toEqual(['open']);
    forwards.drop(id, ME);
    expect(forwards.list()).toEqual([]);
    await expect(get(view.localUrl)).rejects.toThrow();
  });

  it('keeps to 32 for one host', async () => {
    const ports = await Promise.all(Array.from({ length: 33 }, () => freePort()));
    const all = await Promise.all(
      ports.map((port) => codeOf(forwards.open({ hostId: id, remotePort: port, by: ME }))),
    );
    expect(all.filter((code) => code === 'ok')).toHaveLength(32);
    expect(all.filter((code) => code === 'host.forward_limit')).toHaveLength(1);
    expect(forwards.list(id)).toHaveLength(32);
  });

  it('lends one to a piece of work, for as long as its connection lasts', async () => {
    const port = await remotePort();
    const over = new AbortController();
    const loan = { hostId: id, remotePort: port, exact: true, owner: 'sign-in' } as const;
    const first = await forwards.lend({ ...loan, signal: over.signal });
    expect(await get(`http://127.0.0.1:${first.localPort.toString()}`)).toBe('ahoy /');
    expect(forwards.all()).toMatchObject([{ owner: 'sign-in', localPort: port }]);
    expect(forwards.list()).toEqual([]);
    over.abort();
    expect(forwards.all()).toEqual([]);
    await forwards.lend(loan);
    fake.link.cut();
    await expect.poll(() => forwards.all()).toEqual([]);
    await expect(get(`http://127.0.0.1:${port.toString()}`)).rejects.toThrow();
  });
});
