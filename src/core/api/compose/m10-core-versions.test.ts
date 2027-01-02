import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { mirrorPair, said } from './m10-mirror-fixture';
import type { CoreOverrides } from './types';

/** Another version on the host while something works there (L24b §5.22). */

const open = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));
const NEW = '9.9.9-test';
const OLD = '9.9.8-test';
const TIME = { timeout: 60_000 };
const SLOW_MS = 600_000;
const HOUR = 3_600_000;
type Pair = Awaited<ReturnType<typeof open>>;
const statusThere = (h: Pair, runId: string) =>
  h.host.prepare('select status from runs where id = ?').pluck().get(runId);

/**
 * A run at work on a host, and a desktop that finds another version there when it connects again.
 * The Core that takes over is the one of the desktop.
 */
async function working(
  speaks: NonNullable<CoreOverrides['speaks']>,
  { takesMs = SLOW_MS, meanwhile }: Partial<{ takesMs: number; meanwhile(h: Pair): unknown }> = {},
) {
  const says: NonNullable<CoreOverrides['speaks']> = {};
  let made = 0;
  const h = await open({
    host: () => ({ overrides: { speaks: (made += 1) === 1 ? says : {} } }),
  });
  await h.load([said('Slowly', { delayMs: takesMs })]);
  const talk = await h.talk();
  const { runId } = await h.send(talk, 'Take your time');
  await h.until(() => h.run(runId)?.status).toBe('running');
  await h.away();
  await meanwhile?.(h);
  Object.assign(says, speaks);
  h.p.server.link.restore();
  await h.t.client.hosts.connect({ id: h.p.id });
  /** The desktop asks again only from time to time, so its clock goes on faster. */
  const later = <T>(ask: () => T) =>
    h.until(() => {
      h.t.clock.advance(1_000);
      return ask();
    });
  return { ...h, h, runId, talk, later };
}

describe.skipIf(process.platform === 'win32')('a host with another version', TIME, () => {
  it('L24b §4.3: the first message brings Koda to the host', async () => {
    const h = await open({ installed: null, offline: true });
    await h.p.trust();
    expect(h.p.core()).toMatchObject({ state: 'none' });
    const talk = await h.talk();
    const { runId } = await h.send(talk, 'Hello');
    await h.until(() => h.p.link().state).toBe('linked');
    expect(h.p.core()).toMatchObject({ state: 'installed', version: NEW });
    await h.until(() => h.run(runId)?.status).toMatch(/completed|failed/);
    expect(h.run(runId)).toMatchObject({ status: 'completed' });
  });

  it('L24b AC 38: the same contract goes on until the work is done, then it is updated', async () => {
    const { h, p, runId, talk, until, later, run } = await working({ coreVersion: OLD });
    await until(() => p.link().state).toBe('linked');
    await until(() => p.core()).toEqual({ state: 'update_pending', version: OLD, error: null });
    // Nothing of the work is cut, and what is new still goes there.
    p.t.clock.advance(120_000);
    expect(p.starts()).toHaveLength(1);
    const next = await h.send(talk, 'And this');
    await until(() => h.hostRunsOf(next.runId)).toHaveLength(1);
    await h.load([said('Slowly'), said('This too')]);
    p.host.clock.advance(SLOW_MS);
    await later(() => run(runId)?.status).toBe('completed');
    await later(() => run(next.runId)?.status).toBe('completed');
    await later(() => p.core()).toEqual({ state: 'installed', version: NEW, error: null });
    await until(() => p.link().state).toBe('linked');
    expect(p.starts()).toHaveLength(2);
    expect(await h.said(talk)).toHaveLength(4);
  });

  it('L24b AC 37: two desktops of different versions leave the Koda of the other alone', async () => {
    const { h, p, runId, until } = await working({ coreVersion: OLD });
    await until(() => p.core()).toMatchObject({ state: 'update_pending', version: OLD });
    const first = p.host;
    const versionOfFirst = () => readFileSync(join(p.space, 'core-version'), 'utf8');
    const before = versionOfFirst();
    // Under another name this computer is another desktop to the host.
    await h.t.client.hosts.update({ id: p.id, patch: {}, resetNamespace: true });
    await h.t.client.hosts.connect({ id: p.id });
    await p.hosts.reaches(p.id, 'online');
    await h.load([said('From the other one')]);
    await h.ask(await h.talk('Another desktop'), 'Hello');
    expect(p.core()).toEqual({ state: 'installed', version: NEW, error: null });
    p.t.clock.advance(120_000);
    expect(versionOfFirst()).toBe(before);
    expect(p.starts()).toHaveLength(2);
    expect(p.host).not.toBe(first);
    const { conn } = first.core.db;
    expect(conn.prepare('select id, status from runs').all()).toEqual([
      { id: runId, status: 'running' },
    ]);
  });

  it('L24b AC 38: another contract stops what is new, and system.v1 still stops the run', async () => {
    const { h, p, runId, talk, until, later, run, mirror } = await working({
      ...{ coreVersion: OLD, contractVersion: '9.0.0' },
    });
    await until(() => p.link().state).toBe('frozen');
    await until(() => p.core()).toMatchObject({ state: 'incompatible', version: OLD });
    expect(mirror(talk).sync_state).toBe('behind');
    const other = await h.talk('Another one');
    await expect(h.send(other, 'New work')).rejects.toMatchObject({
      code: 'host.core_incompatible',
    });
    await expect(h.send(talk, 'More work')).rejects.toMatchObject({
      code: 'host.core_incompatible',
    });
    await h.t.client.runs.stop({ runId });
    await later(() => p.versions()).toHaveLength(2);
    await until(() => p.link().state).toBe('linked');
    expect(p.core()).toEqual({ state: 'installed', version: NEW, error: null });
    await until(() => run(runId)?.status).toBe('cancelled');
    await until(() => mirror(talk).sync_state).toBe('live');
    const { here, there } = h.logs(talk);
    expect(here.map(({ seq, type }) => [seq, type])).toEqual(
      there.map(({ seq, type }) => [seq, type]),
    );
    await h.load([said('Again')]);
    await h.ask(other, 'New work');
  });

  it('L24b AC 38: a frozen link longer than the offline limit pauses nothing', async () => {
    const { h, p, runId, until } = await working(
      { coreVersion: OLD, contractVersion: '9.0.0' },
      { takesMs: 100 * HOUR },
    );
    await until(() => p.link().state).toBe('frozen');
    h.host.prepare("update link_state set value = ? where key = 'maxOfflineMs'").run(String(HOUR));
    const seen = h.host.prepare("select value from link_state where key = 'lastLinkedAt'").pluck();
    const { clock } = p.host;
    const from = clock.now();
    // Nothing but the pongs of the desktop says that it is still there.
    while (clock.now() - from < 1.2 * HOUR) {
      clock.advance(15_000);
      const poll = { interval: 2, timeout: 5_000 };
      await expect.poll(() => Number(seen.get()), poll).toBe(clock.now());
    }
    expect(p.link().state).toBe('frozen');
    expect(statusThere(h, runId)).toBe('running');
    // Without them the same time is too long.
    await h.away();
    clock.advance(1.2 * HOUR);
    await until(() => statusThere(h, runId)).toBe('paused');
  });

  it('L24b AC 38: a run that the offline limit paused does not hold up the update', async () => {
    const { h, p, runId, until, later } = await working(
      { coreVersion: OLD, contractVersion: '9.0.0' },
      {
        takesMs: 100 * HOUR,
        async meanwhile(there) {
          there.p.host.clock.advance(25 * HOUR);
          await there
            .until(() => there.host.prepare('select status from runs').pluck().all())
            .toEqual(['paused']);
        },
      },
    );
    await later(() => p.versions()).toHaveLength(2);
    await until(() => p.link().state).toBe('linked');
    expect(p.core()).toEqual({ state: 'installed', version: NEW, error: null });
    await until(() => h.run(runId)).toMatchObject({ status: 'paused' });
    await h.load([said('Back at work')]);
    await h.t.client.runs.resume({ runId });
    await later(() => h.run(runId)?.status).toMatch(/completed|waiting_approval/);
  });

  it('L24b §5.22: a person does not want to wait, and the runs are stopped first', async () => {
    const { h, p, runId, until, run } = await working({ coreVersion: OLD });
    await until(() => p.core()).toMatchObject({ state: 'update_pending' });
    await expect(h.t.client.hosts.updateCore({ id: p.id, whenIdle: false })).rejects.toMatchObject({
      code: 'host.busy',
    });
    await expect(h.t.client.hosts.installCore({ id: p.id })).rejects.toMatchObject({
      code: 'host.busy',
    });
    await h.t.client.hosts.updateCore({ id: p.id, whenIdle: false, stopRuns: true });
    await until(() => p.versions()).toHaveLength(2);
    await until(() => run(runId)?.status).toBe('cancelled');
    await until(() => p.core()).toEqual({ state: 'installed', version: NEW, error: null });
  });

  it('L24b AC 38: a newer database keeps its Core at work, and takes nothing new', async () => {
    const { h, p, runId, talk, until } = await working({ schemaVersion: '20991231000000_later' });
    await until(() => p.core()).toMatchObject({ state: 'newer_on_host' });
    await expect(h.send(talk, 'More work')).rejects.toMatchObject({ code: 'host.core_newer' });
    p.t.clock.advance(120_000);
    expect(p.starts()).toHaveLength(1);
    await h.t.client.runs.stop({ runId });
    await until(() =>
      p.host.core.db.conn.prepare('select status from runs where id = ?').pluck().get(runId),
    ).toBe('cancelled');
  });
});
