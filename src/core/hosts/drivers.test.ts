import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startFakeSsh, type FakeSsh } from '../../../test/fake-ssh';
import { gone } from '../../../test/fixtures/processes';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { realClock } from '../kernel';
import { createHostDrivers, type HostDrivers } from './drivers';
import type { HostDriver, HostIdentity } from './ports';
import { openPosixDriver } from './posix/driver';
import { hostRig, type HostRig } from './registry/testing';

let t: MigratedTestDb;
let rig: HostRig;
let fake: FakeSsh;
let there: string;
let id: string;
let drivers: HostDrivers;
/** Rows of the table of processes, as another module keeps them. */
let rows: Map<string, HostIdentity & { hostId: string; exit?: number | null }>;
let served = true;
const forever = new AbortController().signal;

function build() {
  const made = createHostDrivers({
    links: rig.links,
    open: (link, options) =>
      openPosixDriver(
        link,
        {
          clock: realClock,
          ids: t.ids,
          streamSupervisor: '',
          helper: () => Promise.resolve(undefined),
        },
        options,
      ),
    processes: {
      started: (row) => void rows.set(row.id, { hostId: row.hostId, ...row.identity }),
      ended(row, exit) {
        const known = rows.get(row);
        if (known) known.exit = exit;
      },
      open: (hostId) =>
        [...rows]
          .filter(([, row]) => row.hostId === hostId && row.exit === undefined)
          .map(([key, { pgid, startTime }]) => ({ id: key, pgid, startTime })),
    },
    serves: () => served,
    trashDays: () => 7,
    ids: t.ids,
    logger: t.logger,
  });
  rig.state.prepare = made.prepare;
  return made;
}

beforeEach(async () => {
  t = migratedTestDb();
  rig = hostRig(t);
  rows = new Map();
  served = true;
  there = mkdtempSync(join(tmpdir(), 'koda-host-'));
  fake = await startFakeSsh({ users: rig.users, home: there });
  id = rig.add('box', { address: fake.host, port: fake.port });
  rig.trust(id, fake);
  drivers = build();
});
afterEach(async () => {
  drivers.stop();
  rig.links.stop();
  await fake.close();
  t.close();
  rmSync(there, { recursive: true, force: true });
});

const files = () => readdirSync(join(there, '.koda/n', rig.rows.get(id).namespace, 'run'));
async function job(driver: HostDriver, script: string, owned = true) {
  const { rows: table } = drivers.of(id);
  const key = table.newId();
  const command = { argv: ['/bin/sh', '-c', script], cwd: there, env: {} };
  const follow = await driver.start(key, command, {});
  const row = { id: key, owner: 'tool', runId: null, stepId: null, argv: command.argv } as const;
  if (owned) table.started({ ...row, identity: follow.identity });
  follow.stdout.resume();
  follow.stderr.resume();
  follow.ended.catch(() => undefined);
  return { key, ...follow.identity };
}
/** The clock of the links stands still, so only a step of it lets them try again. */
async function online() {
  await expect
    .poll(() => {
      if (rig.links.status(id).state === 'backoff') t.clock.advance(60_000);
      return rig.links.status(id).state;
    })
    .toBe('online');
}

describe.skipIf(process.platform === 'win32')('the driver of a connection', () => {
  it('R5316: removes what a lost link kept from its name before anybody works again', async () => {
    const host = drivers.of(id);
    const again = async (lost: HostDriver) => {
      const waiting = host.next(lost, forever);
      fake.link.cut({ refuse: true });
      await expect.poll(() => rig.links.status(id).state).toBe('backoff');
      fake.link.restore();
      await online();
      return waiting;
    };
    const first = await host.driver();
    const [half, own] = [join(there, 'notes.md.koda-tmp-1'), join(there, 'notes.md')];
    for (const path of [half, own]) writeFileSync(path, 'x');
    host.remains(half);
    host.remains(join(there, 'has-its-name-already'));
    const second = await again(first);
    expect([existsSync(half), existsSync(own)]).toEqual([false, true]);
    // Once is enough: a later file of the same name is not Koda's.
    writeFileSync(half, 'x');
    await again(second);
    expect(existsSync(half)).toBe(true);
  });

  it('is one for everybody who asks, and another one after a cut', async () => {
    const host = drivers.of(id);
    const [a, b] = await Promise.all([host.driver(), host.driver()]);
    expect(a).toBe(b);
    expect(a.found).toEqual([]);
    const waiting = host.next(a, forever);
    fake.link.cut({ refuse: true });
    await expect.poll(() => rig.links.status(id).state).toBe('backoff');
    fake.link.restore();
    await online();
    const next = await waiting;
    expect(next).not.toBe(a);
    expect(await host.whenUp(forever)).toBe(next);
  });

  it('L24b §4.2: ends what nobody waits for before it is used, and leaves the rest alone', async () => {
    const first = await drivers.of(id).driver();
    const mine = await job(first, 'sleep 60');
    const left = await job(first, 'sleep 60');
    // Its start never came back, so there is no row.
    const unknown = await job(first, 'sleep 60', false);
    drivers.of(id).rows.left(left.key);
    // A program without files, and one whose number belongs to somebody else by now.
    const other = t.ids.next('prc');
    rows.set(other, { hostId: id, pgid: process.pid, startTime: 1 });
    fake.link.cut({ refuse: true });
    await expect.poll(() => rig.links.current(id)).toBeUndefined();
    fake.link.restore();
    const second = await drivers.of(id).driver();
    expect(await gone(left.pgid)).toBe(true);
    expect(await gone(unknown.pgid)).toBe(true);
    expect(rows.get(left.key)?.exit).toBeNull();
    expect(rows.get(other)?.exit).toBeNull();
    expect(rows.get(mine.key)).not.toHaveProperty('exit');
    expect(files().some((name) => name.startsWith(mine.key))).toBe(true);
    expect(files().filter((name) => name.startsWith(left.key))).toEqual([]);
    expect(await second.inspect([mine.key])).toMatchObject([{ state: 'alive' }]);
    await second.stop(mine, 0);
  });

  it('L24b AC 99: a job that was cancelled while nobody knew of it is killed and not followed again', async () => {
    const first = await drivers.of(id).driver();
    const [cancelled, goesOn] = [await job(first, 'sleep 60'), await job(first, 'sleep 60')];
    fake.link.cut({ refuse: true });
    await expect.poll(() => rig.links.current(id)).toBeUndefined();
    // Nothing can be sent now, so the end of it is owed.
    drivers.of(id).rows.left(cancelled.key);
    expect(rows.get(cancelled.key)).not.toHaveProperty('exit');
    fake.link.restore();
    const second = await drivers.of(id).driver();
    expect(await gone(cancelled.pgid)).toBe(true);
    expect(rows.get(cancelled.key)?.exit).toBeNull();
    const found = await second.inspect([cancelled.key, goesOn.key]);
    expect(found.filter(({ state }) => state === 'alive')).toHaveLength(1);
    await second.stop(goesOn, 0);
  });

  it('L24b §4.2: a job of a Core that is gone is ended at the first connection', async () => {
    const before = await job(await drivers.of(id).driver(), 'sleep 60');
    drivers.stop();
    rig.restart();
    drivers = build();
    await drivers.of(id).driver();
    expect(await gone(before.pgid)).toBe(true);
    expect(rows.get(before.key)?.exit).toBeNull();
    expect(files()).toEqual([]);
  });

  it('R5657: ends also what somebody waits for, before the folders of Koda go', async () => {
    const driver = await drivers.of(id).driver();
    const left = await job(driver, 'sleep 60');
    const link = rig.links.current(id);
    if (!link) throw new Error('no link');
    await drivers.endAll(link, forever);
    expect(await gone(left.pgid)).toBe(true);
  });

  it('makes no folder on a host that was archived', async () => {
    served = false;
    await rig.links.need(id);
    expect(existsSync(join(there, '.koda'))).toBe(false);
  });

  it('that cannot open keeps the host online, and is tried again', async () => {
    writeFileSync(join(there, '.koda'), 'not a folder');
    await rig.links.need(id);
    expect(rig.links.status(id).state).toBe('online');
    await expect(drivers.of(id).driver()).rejects.toMatchObject({ code: 'host.home_denied' });
    rmSync(join(there, '.koda'));
    const channel = await (
      await drivers.of(id).driver()
    ).run({ argv: ['/bin/echo', 'here'], cwd: there, env: {} }, { class: 'short' });
    channel.stderr.resume();
    expect(await text(channel.stdout)).toBe('here\n');
  });
});

describe('a wait for a host', () => {
  it.skipIf(process.platform === 'win32')(
    'ends with its signal and with the Core, and wants the host for as long as it lasts',
    async () => {
      const host = drivers.of(id);
      const lost = await host.driver();
      fake.link.cut({ refuse: true });
      await expect.poll(() => rig.links.status(id).state).toBe('idle');
      const stop = new AbortController();
      const waiting = host.next(lost, stop.signal);
      await expect.poll(() => rig.links.status(id).state).toBe('backoff');
      stop.abort();
      await expect(waiting).rejects.toMatchObject({ code: 'rpc.cancelled' });
      expect(rig.links.status(id).state).toBe('idle');
      const last = host.whenUp(forever);
      drivers.stop();
      await expect(last).rejects.toMatchObject({ code: 'host.offline' });
    },
  );
});
