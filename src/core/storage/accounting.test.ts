import { existsSync, mkdirSync, truncateSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AgentStorageSchema } from '@koda/contracts/entities/agent-import';
import { createEventStore, createKernelMeta } from '../db';
import { MIGRATIONS, migratedTestDb, seedToolRun, type MigratedTestDb } from '../db/testing';
import { createDomainBus, KodaError, seededRandom, toIso } from '../kernel';
import { seedImageRead } from '../../../test/fixtures/tool-image';
import { tempDir } from '../kernel/testing';
import { createStorage, type Storage } from './index';

const DAY = 86_400_000;
const caller = { principal: 'local-desktop', clientId: 'test' } as const;
let t: MigratedTestDb, out: ReturnType<typeof tempDir>;
let id: ReturnType<typeof seedToolRun>['agentId'], output: string;
let app: Storage, held: string[], vectorBytes: { memory: number; knowledge: number };
let beforeCommit: (() => void) | undefined;

function create() {
  const meta = createKernelMeta(t);
  if (!meta.get('instance.id')) t.db.write((tx) => meta.set(tx, 'instance.id', t.ids.ulid()));
  return createStorage({
    ...t,
    meta,
    events: createEventStore(t),
    domainBus: createDomainBus(),
    random: seededRandom(5),
    randomToken: () => t.ids.ulid(),
    appVersion: 'test',
    dataDir: t.dir,
    osTmpDir: out.path,
    migrations: MIGRATIONS,
    bridge: {
      call: async () => {
        throw new KodaError('core.no_host');
      },
    },
    restart: { request() {} },
    freeDiskBytes: () => undefined,
    settings: {
      workspaceFolder: async () => out.path,
      backupAuto: () => false,
      backupKeep: () => 1,
      workspaceLimitBytes: () => 2 ** 30,
    },
    pathsHeldOpen: () => held,
    vectorBytes: () => vectorBytes,
    agentFolders: () => ({ outputDir: output, restrictToOutputDir: true, extraDirs: [] }),
    fault: (point) => {
      if (point === 'storage.recount.beforeCommit') beforeCommit?.();
    },
  });
}

beforeEach(() => {
  t = migratedTestDb();
  out = tempDir();
  output = join(out.path, 'agents', 'agent');
  mkdirSync(output, { recursive: true });
  id = seedToolRun(t).agentId;
  held = [];
  vectorBytes = { memory: 0, knowledge: 0 };
  beforeCommit = undefined;
  app = create();
});
afterEach(async () => {
  app.stop();
  await app.runner.stop();
  t.close();
  out.cleanup();
});

const view = async (recount = false) =>
  AgentStorageSchema.parse(await app.accounting.storage({ id, recount }, caller));

describe('storage accounting through createStorage', () => {
  it('L10 AC 16: clearCache retains an active file, reports the real bytes freed and publishes the cleanup time', async () => {
    const cache = join(t.dir, 'cache', 'agents', id);
    mkdirSync(cache, { recursive: true });
    const active = join(cache, 'open'),
      expired = join(cache, 'expired');
    writeFileSync(active, 'abc');
    writeFileSync(expired, 'xy');
    held.push(active);
    expect(app.service.clearCache(id)).toEqual({ freedBytes: 2 });
    expect(existsSync(active)).toBe(true);
    expect(existsSync(expired)).toBe(false);
    await app.runner.drain();
    expect(await view()).toMatchObject({
      lastCleanedAt: toIso(t.clock.now()),
      usedBytes: 3,
      breakdown: { cache: 3 },
    });
  });

  it('measures on demand, counts live vectors and repairs drift from the job and projection paths', async () => {
    vectorBytes = { memory: 4 * 384, knowledge: 2 * 384 * 4 };
    writeFileSync(join(output, 'live'), 'abc');
    await app.accounting.ensureMeasured(id);
    expect(await view()).toMatchObject({
      usedBytes: 4611,
      status: 'ok',
      outputDir: output,
      breakdown: { artifacts: 3, ...vectorBytes },
    });
    writeFileSync(join(output, 'live'), 'drifted');
    const first = app.service.recount(id);
    expect(app.jobs.get(first.jobId)?.status).toBe('queued');
    expect(app.service.recount(id)).toEqual(first);
    await app.runner.drain();
    expect(app.jobs.get(first.jobId)?.status).toBe('done');
    expect((await view()).breakdown.artifacts).toBe(7);
    writeFileSync(join(output, 'live'), 'new drift');
    const projection = app.service.rebuildProjections(['agent-storage']);
    await app.runner.drain();
    expect(app.jobs.get(projection.jobId)?.status).toBe('done');
    expect((await view()).breakdown.artifacts).toBe(9);
    writeFileSync(join(output, 'live'), 'now!');
    expect((await view(true)).breakdown.artifacts).toBe(4);
  });

  it('retries when an owner commits during a walk and refuses an unsettled reservation', async () => {
    await app.accounting.ensureMeasured(id);
    beforeCommit = () => {
      beforeCommit = undefined;
      const pending = app.accounting.reserve(id, 4);
      try {
        writeFileSync(join(output, 'new'), 'four');
        t.db.write((tx) => app.accounting.applyDelta(tx, id, { artifacts: 4 }));
      } finally {
        pending.release();
      }
    };
    expect((await view(true)).usedBytes).toBe(4);
    const pending = app.accounting.reserve(id, 20);
    await expect(view(true)).rejects.toMatchObject({ code: 'db.busy' });
    pending.release();
    expect((await view(true)).usedBytes).toBe(4);
  });

  it('boot counts only stale rows, repeats daily and recovers a leased recount after restart', async () => {
    const path = join(output, 'note');
    writeFileSync(path, 'a');
    app.boot({ uncleanShutdown: false });
    await app.runner.drain();
    expect(app.accounting.summary(id).usedBytes).toBe(1);
    writeFileSync(path, 'abc');
    app.boot({ uncleanShutdown: false });
    await app.runner.drain();
    expect(app.accounting.summary(id).usedBytes).toBe(1);
    t.clock.advance(DAY);
    await app.runner.drain();
    expect(app.accounting.summary(id).usedBytes).toBe(3);
    writeFileSync(path, 'changed');
    t.clock.advance(DAY + 1);
    app.stop();
    app = create();
    app.boot({ uncleanShutdown: true });
    await app.runner.drain();
    expect(app.accounting.summary(id).usedBytes).toBe(7);
    const { jobId } = app.service.recount();
    expect(app.jobs.leaseNext()?.id).toBe(jobId);
    app.stop();
    app = create();
    app.boot({ uncleanShutdown: true });
    await app.runner.drain();
    expect(app.jobs.get(jobId)).toMatchObject({ attempts: 1, status: 'done' });
  });

  it('includes disk bytes in the configured workspace quota and never charges an unfinished blob twice', async () => {
    app.boot({ uncleanShutdown: false });
    await app.runner.drain();
    const file = join(output, 'large');
    writeFileSync(file, '');
    truncateSync(file, 2 ** 30 - 5);
    writeFileSync(join(t.dir, 'blobs', '.tmp', 'partial'), 'unfinished');
    const pending = app.accounting.reserveWorkspace(5, 'upload');
    expect(() => app.accounting.reserveWorkspace(1, 'artifact')).toThrowError(
      expect.objectContaining({ code: 'storage.workspace_full' }),
    );
    pending.release();
    expect(() => app.accounting.reserveWorkspace(6, 'upload')).toThrowError(
      expect.objectContaining({ code: 'upload.quota' }),
    );
  });

  it('keeps last good counters when the inspected folder is replaced by a file', async () => {
    writeFileSync(join(output, 'note'), 'ok');
    await app.accounting.ensureMeasured(id);
    const before = app.accounting.summary(id);
    output = join(out.path, 'unsafe');
    writeFileSync(output, 'invalid');
    await expect(view(true)).rejects.toMatchObject({ code: 'storage.dir_unavailable' });
    expect(app.accounting.summary(id)).toEqual({ usedBytes: null, status: null });
    output = join(out.path, 'agents', 'agent');
    expect(app.accounting.summary(id)).toEqual(before);
  });

  it('keeps automatic work out of safe boot and measures an explicit request', async () => {
    writeFileSync(join(output, 'note'), 'fresh');
    app.boot({ uncleanShutdown: false, safeMode: true });
    expect(await app.runner.drain()).toBe(0);
    expect(app.accounting.summary(id)).toEqual({ usedBytes: null, status: null });
    const queued = app.service.recount(id);
    await app.runner.drain();
    expect(app.jobs.get(queued.jobId)?.status).toBe('done');
    expect(app.accounting.summary(id).usedBytes).toBe(5);
  });
  it('cancels a pending refresh before another write on shutdown', async () => {
    writeFileSync(join(output, 'note'), 'fresh');
    beforeCommit = () => app.stop();
    await expect(view(true)).rejects.toMatchObject({ code: 'rpc.cancelled' });
    expect(app.accounting.summary(id)).toEqual({ usedBytes: null, status: null });
  });
  it('rechecks a folder change between the worker read and publication', async () => {
    writeFileSync(join(output, 'first'), 'one');
    const next = join(out.path, 'next');
    mkdirSync(next);
    writeFileSync(join(next, 'second'), 'second');
    beforeCommit = () => {
      beforeCommit = undefined;
      output = next;
    };
    expect(await view(true)).toMatchObject({ usedBytes: 6, outputDir: next });
  });
  it('evicts after a committed limit edit but never after rollback', async () => {
    const limit = 100 * 1024 * 1024;
    const cache = join(t.dir, 'cache', 'agents', id);
    mkdirSync(cache, { recursive: true });
    const active = join(cache, 'held'),
      cold = join(cache, 'old');
    held.push(active);
    writeFileSync(active, '12345678');
    writeFileSync(cold, 'abcd');
    const file = join(output, 'large');
    writeFileSync(file, '');
    truncateSync(file, limit - 10);
    expect((await view(true)).usedBytes).toBe(limit + 2);
    function edit(commit: boolean) {
      t.db.write((tx) => {
        tx.conn.prepare('update agents set storage_limit_bytes=? where id=?').run(limit, id);
        app.accounting.onLimitChanged(tx, id);
        if (!commit) throw new KodaError('db.conflict');
      });
    }
    expect(() => edit(false)).toThrowError(expect.objectContaining({ code: 'db.conflict' }));
    expect(await app.runner.drain()).toBe(0);
    expect(existsSync(cold)).toBe(true);
    edit(true);
    expect(app.accounting.summary(id).status).toBe('full');
    await app.runner.drain();
    expect(existsSync(cold)).toBe(false);
    expect(existsSync(active)).toBe(true);
    expect(await view()).toMatchObject({
      usedBytes: limit - 2,
      status: 'near',
      breakdown: { cache: 8 },
    });
  });
  it('counts distinct custom output trees exactly once and keeps agent cache out of the workspace category', async () => {
    app.boot({ uncleanShutdown: false });
    await app.runner.drain();
    writeFileSync(join(output, 'in-workspace'), '1234');
    expect(app.service.stats().workspaceBytes).toBe(4);
    output = join(out.path, 'custom');
    mkdirSync(output);
    writeFileSync(join(output, 'elsewhere'), '123');
    mkdirSync(join(t.dir, 'cache', 'agents', id), { recursive: true });
    writeFileSync(join(t.dir, 'cache', 'agents', id, 'cache'), 'uncounted');
    writeFileSync(join(t.dir, 'cache', 'global'), 'bytes');
    expect(app.service.stats()).toMatchObject({ workspaceBytes: 12, cacheBytes: 14 });
  });
  it('requires a new measurement when the resolved output changes without a database edit', async () => {
    writeFileSync(join(output, 'first'), 'one');
    await app.accounting.ensureMeasured(id);
    output = join(out.path, 'after-unlock');
    mkdirSync(output);
    writeFileSync(join(output, 'updated'), 'different');
    expect(() => app.accounting.reserve(id, 5)).toThrowError(
      expect.objectContaining({ code: 'db.busy' }),
    );
    await app.accounting.ensureMeasured(id);
    expect(app.accounting.summary(id)).toEqual({ status: 'ok', usedBytes: 9 });
  });
  it('rejects a redirected cache root before measuring any nested path', async () => {
    const target = join(out.path, 'cache');
    mkdirSync(join(target, 'agents'), { recursive: true });
    writeFileSync(join(target, 'agents', 'foreign'), 'bytes');
    symlinkSync(target, join(t.dir, 'cache'), 'junction');
    expect(() => app.service.stats()).toThrowError(
      expect.objectContaining({ code: 'storage.dir_unavailable' }),
    );
  });
});

it('never reserves growth against an unconfirmed boot folder and permits growth after automatic confirmation', async () => {
  writeFileSync(join(output, 'note'), 'old');
  await app.accounting.ensureMeasured(id);
  app.stop();
  await app.runner.stop();
  output = join(out.path, 'current');
  mkdirSync(output);
  writeFileSync(join(output, 'note'), 'current');
  app = create();
  app.boot({ uncleanShutdown: false });
  expect(() => app.accounting.reserve(id, 1)).toThrowError(
    expect.objectContaining({ code: 'db.busy' }),
  );
  expect(app.accounting.summary(id)).toEqual({ usedBytes: null, status: null });
  app.accounting.reserve(id, 0).release();
  await app.runner.drain();
  expect(app.accounting.summary(id)).toEqual({ usedBytes: 7, status: 'ok' });
  app.accounting.reserve(id, 1).release();
});

it('L02 §5.6 / L16 AC 27: recounts live native files after replacement or deletion during a worker snapshot', async () => {
  const seeded = seedImageRead(t, 'running');
  id = seeded.agentId;
  const owner = { kind: 'tool_result' as const, id: seeded.step };
  const old = await app.blobs.put(Buffer.from('first'), owner);
  const fresh = await app.blobs.put(Buffer.from('next'), owner);
  const bind = t.db.conn.prepare('insert into native_tool_files(step_id,blob_id) values(?,?)');
  bind.run(seeded.step, old.id);
  expect((await view(true)).breakdown.artifacts).toBe(5);
  beforeCommit = () => {
    beforeCommit = undefined;
    t.db.write(({ conn }) => {
      conn.prepare('delete from native_tool_files where step_id=?').run(seeded.step);
      bind.run(seeded.step, fresh.id);
    });
  };
  expect((await view(true)).breakdown.artifacts).toBe(4);
  beforeCommit = () => {
    beforeCommit = undefined;
    t.db.conn.prepare('delete from steps where id=?').run(seeded.step);
  };
  expect((await view(true)).breakdown.artifacts).toBe(0);
});
