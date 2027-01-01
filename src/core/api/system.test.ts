import { join } from 'node:path';
import Database from 'better-sqlite3';
import { createRouterClient } from '@orpc/server';
import { afterEach, describe, expect, it } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import { EVENT_CATALOGUE } from '@koda/contracts/events';
import { resolveMeta } from '@koda/contracts/procedure-meta';
import { meta, procedureMeta, type FeedFrame, type ProcedurePath } from '@koda/contracts/rpc';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import { CHECKPOINT_EVERY_MS } from '../db';
import { EXIT_CODES, exitCodeFor } from '../kernel';
import { tempDir } from '../kernel/testing';
import { createInProcessClient } from './client';
import { BOOT_STABLE_AFTER_MS } from './compose';
import { createRouter } from './router';
import type { SystemFacade } from './routes/system';
import { servedProcedures } from './routes/shared';
import { isCompatibleContract } from './system-facade';
import { openTestCore } from './testing';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function core(...args: Parameters<typeof openTestCore>) {
  const t = openTestCore(...args);
  cleanups.push(() => t.close());
  return t;
}

function dir() {
  const d = tempDir();
  cleanups.push(() => d.cleanup());
  return d.path;
}

function metaValue(dataDir: string, key: string): unknown {
  const db = new Database(join(dataDir, 'koda.db'), { readonly: true });
  try {
    const raw = db.prepare('select value from kernel_meta where key = ?').pluck().get(key);
    return raw === undefined ? undefined : JSON.parse(raw as string);
  } finally {
    db.close();
  }
}

function events(dataDir: string): { name: string; payload: string; audit: number }[] {
  const db = new Database(join(dataDir, 'koda.db'), { readonly: true });
  try {
    return db.prepare('select name, payload, audit from events order by seq').all() as {
      name: string;
      payload: string;
      audit: number;
    }[];
  } finally {
    db.close();
  }
}

/** The KodaError a call fails with. */
async function failure(call: Promise<unknown>) {
  try {
    await call;
  } catch (error) {
    return toKodaError(error);
  }
  throw new Error('expected the call to fail');
}

const HELLO = {
  contractVersion: CONTRACT_VERSION,
  client: { kind: 'desktop' as const, version: '1' },
};

describe('system.hello (L01 §3.3, §5.9)', () => {
  it('reports the boot facts with buildId and dataEpoch', async () => {
    const t = core({ buildId: 'abc123.42' });
    const hello = await createInProcessClient(t.core).system.hello(HELLO);
    expect(hello).toMatchObject({
      contractVersion: CONTRACT_VERSION,
      buildId: 'abc123.42',
      coreEpoch: 1,
      safeMode: false,
      principal: 'local-desktop',
    });
    expect(hello.dataEpoch).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(hello.dataEpoch).not.toBe(hello.instanceId);
    expect(core().core.hello('local-desktop').buildId).toBe('dev');
  });

  it('L01 AC 17: a different contract minor fails contract.incompatible; system.v1.version works for a host of another major', async () => {
    const t = core({}, undefined, {
      guards: { scopes: { scopesOf: () => ['read'] } },
    });
    const [major, minor] = CONTRACT_VERSION.split('.').map(Number);
    const other = `${major}.${(minor ?? 0) + 1}.0`;
    const error = await createInProcessClient(t.core)
      .system.hello({ ...HELLO, contractVersion: other })
      .catch(toKodaError);
    expect(error).toMatchObject({
      code: 'contract.incompatible',
      messageRef: { params: { core: CONTRACT_VERSION, client: other } },
    });
    const host = createInProcessClient(t.core, 'host:hst_01JF0000000000000000000000');
    await expect(host.system.v1.version({})).resolves.toMatchObject({
      contractVersion: CONTRACT_VERSION,
      buildId: 'dev',
      platform: 'linux',
    });
    expect(resolveMeta(meta['system.v1.version']).frozen).toBe('system.v1');
  });

  it('applies the pre-1.0 and semver rules', () => {
    expect(isCompatibleContract('0.2.0', '0.2.7')).toBe(true);
    expect(isCompatibleContract('0.2.0', '0.3.0')).toBe(false);
    expect(isCompatibleContract('1.2.0', '1.9.1')).toBe(true);
    expect(isCompatibleContract('1.2.0', '2.0.0')).toBe(false);
    expect(isCompatibleContract('0.2.0', 'banana')).toBe(false);
  });
});

describe('restart and resubscription (L01 §5.4)', () => {
  it('L01 AC 4: the next Core echoes the new coreEpoch and the feed resumes from the last seq without resync', async () => {
    const d = dir();
    const first = openTestCore({ coreEpoch: 1 }, d);
    first.core.settings.set('a', 1, 'system');
    const lastSeq = first.core.feed.head();
    const instanceId = first.core.hello('local-desktop').instanceId;
    first.crash();
    const second = core({ coreEpoch: 2 }, d, { clockStart: first.clock.now() + 1_000 });
    const client = createInProcessClient(second.core);
    const hello = await client.system.hello(HELLO);
    expect(hello).toMatchObject({ coreEpoch: 2, instanceId });
    second.core.settings.set('b', 2, 'system');
    const stream = await client.feed.changes({ after: lastSeq });
    const next = (await stream.next()).value as FeedFrame;
    expect(next).toMatchObject({ type: 'items', items: [{ entityId: 'b' }] });
    await stream.return?.();
  });
});

describe('boot stability (L01 §5.2 steps 6 and 12)', () => {
  it('L01 AC 24: a Core killed 10 s after ready leaves boot.stable false and the next boot passes previousBootStable false; one that ran 61 s passes true', () => {
    const d = dir();
    const seen: boolean[] = [];
    const recovery = {
      recover: (a: { previousBootStable: boolean }) => seen.push(a.previousBootStable),
    };
    const first = openTestCore({}, d, { recovery });
    first.core.markReady();
    first.clock.advance(10_000);
    expect(metaValue(d, 'boot.stable')).toBe(false);
    first.crash();
    const second = openTestCore({}, d, { recovery, clockStart: first.clock.now() + 1_000 });
    expect(second.core.boot).toMatchObject({
      previousShutdown: 'running',
      previousBootStable: false,
    });
    second.core.markReady();
    second.clock.advance(BOOT_STABLE_AFTER_MS + 1_000);
    expect(metaValue(d, 'boot.stable')).toBe(true);
    second.crash();
    const third = openTestCore({}, d, { recovery, clockStart: second.clock.now() + 1_000 });
    cleanups.push(() => third.close());
    expect(seen).toEqual([true, false, true]);
    expect(third.core.boot).toMatchObject({
      previousShutdown: 'running',
      previousBootStable: true,
      bootId: '3',
    });
    const names = events(d).map((e) => e.name);
    expect(names.filter((n) => n === 'core.recovered_from_crash')).toHaveLength(2);
  });

  it('records the L01 §3.5 boot events with catalogue payloads', () => {
    const d = dir();
    const t = core({ safeMode: true, safeModeReason: 'crash-loop' }, d);
    t.core.close();
    const rows = events(d);
    for (const row of rows) {
      const spec = EVENT_CATALOGUE[row.name as keyof typeof EVENT_CATALOGUE];
      expect(spec.payload.safeParse(JSON.parse(row.payload)).success).toBe(true);
    }
    expect(rows.find((r) => r.name === 'core.safe_mode_entered')).toMatchObject({ audit: 1 });
    expect(
      JSON.parse(rows.find((r) => r.name === 'core.safe_mode_entered')?.payload ?? '{}'),
    ).toEqual({ reason: 'crash-loop' });
  });
});

describe('safe mode (L01 §5.3)', () => {
  it('L01 AC 5: a Core started in safe mode reports safeMode in hello and arms no timers', async () => {
    const t = core({ safeMode: true });
    // What the start wrote is moved out of the log once (R5518), and nothing comes after that.
    t.clock.advance(CHECKPOINT_EVERY_MS);
    expect(t.clock.pendingTimers()).toBe(0);
    const hello = await createInProcessClient(t.core).system.hello(HELLO);
    expect(hello.safeMode).toBe(true);
    expect((await createInProcessClient(t.core).system.info({})).safeMode).toBe(true);
  });

  it('leaveSafeMode asks the host to restart normally; headless it fails core.no_host; outside safe mode it does nothing', async () => {
    let restarts = 0;
    const host = { restartNormally: () => void (restarts += 1) };
    const safe = core({ safeMode: true }, undefined, { ports: { host } });
    await expect(createInProcessClient(safe.core).system.leaveSafeMode({})).resolves.toMatchObject({
      value: { ok: true },
    });
    expect(restarts).toBe(1);
    const normal = core({}, undefined, { ports: { host } });
    await createInProcessClient(normal.core).system.leaveSafeMode({});
    expect(restarts).toBe(1);
    const headless = core({ safeMode: true });
    const error = await failure(createInProcessClient(headless.core).system.leaveSafeMode({}));
    expect(error.code).toBe('core.no_host');
  });
});

describe('health, activity and metrics (L01 §3.3)', () => {
  it('reports the lifecycle state, uptime and streams; activity is idle; metrics are real', async () => {
    const t = core({}, undefined, {
      ports: {
        eventLoop: { lagMs: () => 3 },
        processStats: { rssBytes: () => 50_000_000, cpuMicros: () => 2_000_000 },
        freeDiskBytes: () => 9_000,
      },
    });
    const client = createInProcessClient(t.core);
    t.core.markReady();
    t.clock.advance(4_000);
    await expect(client.system.health({})).resolves.toEqual({
      state: 'ready',
      uptimeMs: 4_000,
      eventLoopLagMs: 3,
      dbWriterQueue: 0,
      activeStreams: 0,
    });
    await expect(client.system.activity({})).resolves.toMatchObject({
      runningRuns: 0,
      // The setting of L01 §5.6 is on by default.
      keepAwake: true,
    });
    await expect(client.system.v1.metrics({})).resolves.toEqual({
      uptimeMs: 4_000,
      rssBytes: 50_000_000,
      cpuPercent: 50,
      eventLoopLagMs: 3,
      runningRuns: 0,
      diskFreeBytes: 9_000,
    });
    const unknownDisk = core({}, undefined, { ports: { freeDiskBytes: () => undefined } });
    const metrics = await createInProcessClient(unknownDisk.core).system.v1.metrics({});
    expect(metrics.diskFreeBytes).toBeNull();
  });
});

describe('contract shape (L01 §3.2, §5.10)', () => {
  it('L01 AC 10: every procedure the router serves has kind and access, and a scope unless local-only', () => {
    const t = core();
    const paths = servedProcedures(t.core.router);
    expect(paths.length).toBeGreaterThan(0);
    for (const path of Object.keys(meta) as ProcedurePath[]) {
      const m = procedureMeta(path);
      expect(m?.kind, path).toBeDefined();
      expect(m?.access, path).toBeDefined();
      if (m && m.access !== 'local-only') expect(m.scope, path).toBeDefined();
    }
  });

  it('L01 AC 34: a handler returning a field outside its output schema never sends it; a wrong type fails core.internal', async () => {
    const t = core();
    const base = { clock: t.clock, bus: t.core.bus, feed: t.core.feed } as unknown as SystemFacade;
    const facade = (info: () => unknown) =>
      ({ ...base, info, streams: t.core.streams }) as unknown as SystemFacade;
    const make = (info: () => unknown) =>
      createRouterClient(
        createRouter({
          system: facade(info),
          secrets: undefined,
          storage: undefined,
          agents: undefined,
          settings: undefined,
          conversations: undefined,
          search: undefined,
          catalogue: undefined,
          providers: undefined,
          modelPolicy: undefined,
          integrity: undefined,
        }),
        { context: { principal: 'local-desktop', clientId: 'x' } },
      );
    const good = t.core.info();
    const extra = await make(() => ({ ...good, secretPath: '/etc/shadow' })).system.info({});
    expect(extra).not.toHaveProperty('secretPath');
    const bad = await failure(make(() => ({ ...good, safeMode: 'yes' })).system.info({}));
    expect(bad.code).toBe('core.internal');
  });
});

describe('second Core (L01 §5.1)', () => {
  it('L01 AC 2: a second Core on a held data dir fails core.datadir_locked (exit 3) and writes nothing', () => {
    const d = dir();
    const first = core({}, d);
    const before = events(d).length;
    let thrown: unknown;
    try {
      openTestCore({}, d);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ code: 'core.datadir_locked' });
    expect(exitCodeFor(toKodaError(thrown))).toBe(EXIT_CODES.datadirLocked);
    expect(EXIT_CODES.datadirLocked).toBe(3);
    expect(events(d)).toHaveLength(before);
    expect(metaValue(d, 'boot.count')).toBe(1);
    void first;
  });
});
