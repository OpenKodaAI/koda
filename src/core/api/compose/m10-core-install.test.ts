import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HostJobProgress } from '@koda/contracts/entities/hosts';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { POLL } from './m4-fixture';
import { twoCores, type TwoCores } from './m10-two-cores-fixture';

/** Koda gets onto a host and follows the version of the desktop (L24b §5.13, §5.22). */

const pair = twoCores(() => startFakeProviderServer([...defaultRoutes]));
const NEW = '9.9.9-test';
const OLD = '9.9.8-test';
const TIME = { timeout: 60_000 };

const names = (p: TwoCores) =>
  p.t.db
    .prepare(
      `select name from events where name in ('host.core_installed', 'host.core_updated') order by seq`,
    )
    .pluck()
    .all();

async function watch(p: TwoCores, jobId: string): Promise<HostJobProgress[]> {
  const seen: HostJobProgress[] = [];
  for await (const frame of await p.t.client.hosts.job({ jobId })) {
    if (frame.type === 'items') seen.push(...frame.items);
    if (frame.type === 'end') break;
  }
  return seen;
}

/** The connection breaks, and a person connects again. */
async function again(p: TwoCores): Promise<void> {
  p.server.link.cut();
  await expect.poll(() => p.hosts.state(p.id), POLL).not.toBe('online');
  p.server.link.restore();
  await p.t.client.hosts.connect({ id: p.id });
  await p.hosts.reaches(p.id, 'online');
}

describe.skipIf(process.platform === 'win32')('Koda on a host', TIME, () => {
  it('L24b §5.13: a person installs it, sees each step, and both know each other then', async () => {
    const p = await pair({ installed: null });
    await p.trust();
    expect(p.link().state).toBe('absent');
    const { jobId } = (await p.t.client.hosts.installCore({ id: p.id })).value;
    const seen = await watch(p, jobId);
    expect([...new Set(seen.map(({ step }) => step))]).toEqual([
      'connect',
      'inspect',
      'download',
      'verify',
      'unpack',
      'place',
      'stop',
      'start',
    ]);
    expect(seen.at(-1)).toEqual({ step: 'start', pct: 100, done: true });
    expect(seen.filter(({ done }) => done)).toHaveLength(1);
    await p.reaches('linked');
    expect(p.core()).toEqual({ state: 'installed', version: NEW, error: null });
    expect(names(p)).toEqual(['host.core_installed']);
    expect(p.starts()).toHaveLength(1);

    const key = join(p.space, 'data/link.key');
    expect(statSync(key).mode & 0o777).toBe(0o600);
    // Its name was never in an argument, and nothing of the upload is left.
    expect(readdirSync(join(p.space, 'data')).filter((name) => name.includes('.tmp'))).toEqual([]);
    const said = p.server.log.commands.map(({ command }) => command).join('\n');
    expect(said).not.toContain(readFileSync(key).toString('base64'));
    expect(readFileSync(join(p.space, 'core-version'), 'utf8')).toBe(`${NEW}\n`);
  });

  it('L24b §5.13: a second click is the same job, and a host without a Core has none', async () => {
    const p = await pair({ installed: null });
    await p.trust();
    const [one, two] = await Promise.all([
      p.t.client.hosts.installCore({ id: p.id }),
      p.t.client.hosts.installCore({ id: p.id }),
    ]);
    expect(two.value.jobId).toBe(one.value.jobId);
    await watch(p, one.value.jobId);
    expect(p.lines('downloads')).toHaveLength(1);
    const server = await p.hosts.server();
    const plain = await p.hosts.add('plain', server);
    await p.hosts.trust(plain, server);
    await expect(p.t.client.hosts.installCore({ id: plain })).rejects.toMatchObject({
      code: 'host.mode_unavailable',
    });
    await expect(
      p.t.client.hosts.job({ jobId: 'job_01J00000000000000000000000' }),
    ).rejects.toMatchObject({ code: 'rpc.not_found' });
  });

  it('L24b §4.3: a first install that fails says why, and only a person tries it again', async () => {
    const p = await pair({ installed: null });
    p.broken(true, NEW);
    await p.trust();
    const { jobId } = (await p.t.client.hosts.installCore({ id: p.id })).value;
    expect((await watch(p, jobId)).at(-1)).toEqual({
      step: 'start',
      pct: null,
      done: true,
      error: { code: 'host.install_failed', params: { step: 'start', reason: 'failed' } },
    });
    expect(p.core()).toEqual({
      state: 'install_failed',
      version: null,
      error: 'host.install_failed',
    });
    expect(p.link().state).toBe('absent');
    await again(p);
    expect(p.starts()).toHaveLength(1);
    p.broken(false, NEW);
    await watch(p, (await p.t.client.hosts.installCore({ id: p.id })).value.jobId);
    await p.reaches('linked');
    expect(p.core()).toEqual({ state: 'installed', version: NEW, error: null });
    // The files were there. Only the start was missing.
    expect(p.lines('downloads')).toHaveLength(1);
  });

  it('L24b §4.3: a connection that breaks is no failed install', async () => {
    const p = await pair({ installed: null });
    await p.trust();
    writeFileSync(join(p.home, 'no-release'), '');
    const { jobId } = (await p.t.client.hosts.installCore({ id: p.id })).value;
    p.server.link.cut();
    expect((await watch(p, jobId)).at(-1)).toMatchObject({
      done: true,
      error: { code: 'host.offline' },
    });
    expect(p.core()).toMatchObject({ state: 'none', version: null });
    expect(p.core().error).not.toBe('host.install_failed');
    rmSync(join(p.home, 'no-release'));
  });

  it('L24b AC 38: another version without work is replaced when the desktop finds it', async () => {
    const p = await pair({ installed: OLD });
    const key = readFileSync(join(p.space, 'data/link.key'));
    await p.trust();
    await expect.poll(() => p.versions(), POLL).toEqual([OLD, NEW]);
    await expect.poll(() => p.core(), POLL).toMatchObject({ state: 'installed', version: NEW });
    await p.reaches('linked');
    expect(names(p)).toEqual(['host.core_updated']);
    expect(readFileSync(join(p.space, 'core-version'), 'utf8')).toBe(`${NEW} ${OLD}\n`);
    // The same database and the same key: it is the same Koda.
    expect(readFileSync(join(p.space, 'data/link.key')).equals(key)).toBe(true);
    expect(p.host.core.boot.previousShutdown).toBe('clean');
    // The version before it stays for a day, for the way back.
    expect(existsSync(join(p.home, '.koda/core', OLD))).toBe(true);
  });

  it('L24b AC 99: an update that fails leaves the version before it at work', async () => {
    const p = await pair({ installed: OLD });
    p.broken(true, NEW);
    await p.trust();
    await expect.poll(() => p.versions(), POLL).toEqual([OLD, NEW, OLD]);
    await p.reaches('linked', 50);
    expect(await p.cores().current(p.id)?.call.system.v1.version({})).toMatchObject({
      coreVersion: OLD,
    });
    expect(p.core()).toEqual({ state: 'installed', version: OLD, error: 'host.install_failed' });
    expect(readFileSync(join(p.space, 'core-version'), 'utf8')).toBe(`${OLD} ${NEW}\n`);
    // Not again and again on this connection. The next one tries it once more.
    p.t.clock.advance(60_000);
    expect(p.versions()).toHaveLength(3);
    p.broken(false, NEW);
    await again(p);
    await expect
      .poll(() => p.core(), POLL)
      .toEqual({
        ...{ state: 'installed', version: NEW, error: null },
      });
    await p.reaches('linked', 50);
  });

  it('L24b §5.22: an update that the connection cuts goes on with the next one', async () => {
    const p = await pair({ installed: OLD });
    writeFileSync(join(p.home, 'slow-release'), '');
    await p.trust();
    await expect.poll(() => p.core().state, POLL).toBe('installing');
    await expect.poll(() => p.lines('downloads'), POLL).toHaveLength(1);
    p.server.link.cut();
    await expect.poll(() => p.core(), POLL).toMatchObject({ state: 'installed', version: OLD });
    rmSync(join(p.home, 'slow-release'));
    p.server.link.restore();
    await p.t.client.hosts.connect({ id: p.id });
    await expect.poll(() => p.versions(), POLL).toContain(NEW);
    await expect
      .poll(() => p.core(), POLL)
      .toEqual({ state: 'installed', version: NEW, error: null });
  });

  it('L24b AC 38: a database of a later version stays with its Core, and nothing is replaced', async () => {
    const p = await pair({
      installed: OLD,
      host: () => ({ overrides: { speaks: { schemaVersion: '20991231000000_later' } } }),
    });
    await p.trust();
    await p.reaches('frozen');
    expect(p.link().error).toBe('host.core_newer');
    expect(p.core()).toEqual({ state: 'newer_on_host', version: OLD, error: null });
    await expect(p.t.client.hosts.updateCore({ id: p.id, whenIdle: true })).rejects.toMatchObject({
      code: 'host.core_newer',
    });
    expect(p.versions()).toEqual([OLD]);
    const { call } = p.cores().frozen(p.id) ?? {};
    expect(await call?.system.v1.listRuns({})).toEqual({ items: [] });
  });

  it('L24b §5.22: a Core that is older than its database says so, and the right one is started', async () => {
    const p = await pair({ installed: OLD });
    // The desktop came back from an older copy of its own data.
    p.broken(true, OLD, 4);
    writeFileSync(join(p.space, 'core-version'), `${NEW} ${OLD}\n`);
    const { cpSync } = await import('node:fs');
    cpSync(join(p.home, '.koda/core', OLD), join(p.home, '.koda/core', NEW), { recursive: true });
    await p.trust();
    await p.reaches('linked', 50);
    expect(p.versions()).toEqual([OLD, NEW]);
    expect(p.core()).toMatchObject({ state: 'installed', version: NEW });
  });
});
