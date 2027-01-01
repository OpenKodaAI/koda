import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEventStore } from '../db';
import { migratedTestDb, seedToolRun, type MigratedTestDb } from '../db/testing';
import { createDomainBus } from '../kernel';
import { createAgentCache } from './agent-cache';
import { createAgentQuota } from './agent-quota';
import { storageLayout } from './layout';

const LIMIT = 100 * 1024 * 1024;
let t: MigratedTestDb, id: string, folder: string;
let cache: ReturnType<typeof createAgentCache>;
let quota: ReturnType<typeof createAgentQuota>;
let held: string[];

beforeEach(() => {
  t = migratedTestDb();
  held = [];
  id = seedToolRun(t).agentId;
  const layout = storageLayout(t.dir);
  folder = join(layout.agentCache, id);
  mkdirSync(folder, { recursive: true });
  quota = createAgentQuota({
    ...t,
    events: createEventStore(t),
    domainBus: createDomainBus(),
    workspaceLimit: () => null,
    workspaceBytes: () => 0,
    disk: { assertWritable() {} },
  });
  cache = createAgentCache({ ...t, quota, layout, pathsHeldOpen: () => held });
  t.db.write((tx) => {
    tx.conn.prepare('update agents set storage_limit_bytes=? where id=?').run(LIMIT, id);
    quota.measured(tx, id, { artifacts: LIMIT - 10, knowledge: 0, memory: 0, cache: 0 });
  });
});
afterEach(() => t.close());

function add(name: string, size: number, accessed: number) {
  const path = join(folder, name);
  writeFileSync(path, Buffer.alloc(size));
  utimesSync(path, accessed, accessed);
  t.db.write((tx) => quota.applyDelta(tx, id, { cache: size }));
  return path;
}

describe('agent cache lifecycle', () => {
  it('L10 AC 16: clears nested files, preserves active paths and stamps lastCleanedAt', () => {
    mkdirSync(join(folder, 'nested'));
    const old = add('nested/old', 3, 1000);
    const live = add('nested/live', 4, 1001);
    held.push(live);
    const newest = add('newest', 5, 1002);
    const now = t.clock.now();
    expect(cache.clearCache(id)).toEqual({ freedBytes: 8 });
    expect(existsSync(live)).toBe(true);
    expect(existsSync(old) || existsSync(newest)).toBe(false);
    expect(quota.read(id)).toMatchObject({ cache: 4, lastCleanedAt: now });
    t.clock.advance(60_000);
    held = [];
    expect(cache.clearCache()).toEqual({ freedBytes: 4 });
    expect(existsSync(live)).toBe(false);
    expect(quota.read(id)).toMatchObject({ cache: 0, lastCleanedAt: t.clock.now() });
  });

  it('evicts least recently used files to eighty percent of the available share and skips a live file', () => {
    const heldFile = add('a', 2, 1000);
    held.push(heldFile);
    const old = add('z', 3, 1001);
    const recent = add('b', 6, 1002);
    cache.evict(id);
    expect(quota.read(id)).toMatchObject({ cache: 8, lastCleanedAt: null });
    expect(existsSync(heldFile) && existsSync(recent)).toBe(true);
    expect(existsSync(old)).toBe(false);
    add('new', 2, 1003);
    cache.evict(id);
    expect(quota.read(id).cache).toBe(10);
  });

  it('counts job-owned shell rings towards the target without unlinking them', () => {
    t.db.write((tx) => quota.applyDelta(tx, id, { cache: 4 }));
    const old = add('old', 4, 1000);
    const recent = add('recent', 4, 1001);
    cache.evict(id);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(recent)).toBe(true);
    expect(quota.read(id).cache).toBe(8);
  });

  it('does not follow a planted directory junction or hard-linked file', () => {
    const outside = join(t.dir, 'outside');
    mkdirSync(outside);
    const target = join(outside, 'original');
    writeFileSync(target, 'unchanged');
    symlinkSync(outside, join(folder, 'link'), 'junction');
    linkSync(target, join(folder, 'alias'));
    add('other', 1, 1000);
    expect(cache.clearCache(id).freedBytes).toBe(1);
    expect(readFileSync(target, 'utf8')).toBe('unchanged');
    expect(existsSync(join(folder, 'alias'))).toBe(true);
  });

  it('rejects a replaced cache root before removing anything', () => {
    const other = seedToolRun(t).agentId;
    symlinkSync(folder, join(storageLayout(t.dir).agentCache, other), 'junction');
    const target = add('mine', 1, 1000);
    expect(() => cache.clearCache(other)).toThrowError(
      expect.objectContaining({ code: 'storage.dir_unavailable' }),
    );
    expect(existsSync(target)).toBe(true);
    expect(quota.read(other).lastCleanedAt).toBeNull();
  });
});
