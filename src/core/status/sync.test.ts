import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import type { SyncJobKind, SyncOwner } from './ports';
import { SYNC_NOW_MS, createSyncStatus, type SyncStatus } from './sync';

const T0 = Date.UTC(2026, 0, 1, 10);
const MINUTE = 60_000;

let t: MigratedTestDb;
let sync: SyncStatus;
let asked: { kind: SyncJobKind; ids: readonly string[] }[];
let refuses: boolean;

beforeEach(() => {
  t = migratedTestDb();
  t.clock.set(T0);
  t.db.conn.prepare('delete from sync_jobs').run();
  asked = [];
  refuses = false;
  const owner = (kind: SyncJobKind): SyncOwner => ({
    kind,
    runNow(ids = []) {
      if (refuses) return { started: 0 };
      asked.push({ kind, ids });
      return { started: ids.length };
    },
  });
  sync = createSyncStatus({
    db: t.db,
    clock: t.clock,
    owners: [owner('catalogue'), owner('forge')],
  });
});
afterEach(() => t.close());

interface Job {
  state?: 'idle' | 'running' | 'failing';
  success?: number | null;
  started?: number | null;
  network?: 0 | 1;
}
function job(id: string, over: Job = {}) {
  const [kind, target] = id.split(':');
  t.db.conn
    .prepare(
      `insert into sync_jobs
         (id, kind, target_id, state, last_started_at, last_success_at, network_error)
       values (?, ?, ?, ?, ?, ?, ?)
       on conflict (id) do update set state = excluded.state,
         last_started_at = excluded.last_started_at, last_success_at = excluded.last_success_at,
         network_error = excluded.network_error`,
    )
    .run(
      id,
      kind,
      target,
      over.state ?? 'idle',
      over.started ?? null,
      over.success === undefined ? T0 : over.success,
      over.network ?? 0,
    );
}

describe('synchronization in the status bar (L22 §4.2, §5.6)', () => {
  it('L22 AC 14: none, syncing, offline, and a failure that is not of the network', () => {
    expect(sync.view()).toEqual({
      sync: 'none',
      syncDetail: { lastSuccessAt: null, failing: 0, jobs: [] },
    });
    job('catalogue:models.dev');
    expect(sync.view()).toMatchObject({
      sync: 'synced',
      syncDetail: { jobs: [{ kind: 'catalogue', state: 'idle' }] },
    });
    job('catalogue:models.dev', { state: 'running' });
    expect(sync.view().sync).toBe('syncing');
    job('catalogue:models.dev');
    job('forge:rep_1', { state: 'failing' });
    expect(sync.view()).toMatchObject({ sync: 'synced', syncDetail: { failing: 1 } });

    expect(sync.setOnline(false)).toBe(true);
    expect(sync.setOnline(false)).toBe(false);
    expect(sync.view().sync).toBe('offline');
    sync.setOnline(true);
    expect(sync.view().sync).toBe('synced');
  });

  it('L22 AC 14: without a word of the system, every job without a network is offline', () => {
    job('catalogue:models.dev', { state: 'failing', network: 1 });
    job('forge:rep_1', { state: 'failing', network: 1 });
    expect(sync.view()).toMatchObject({ sync: 'offline', syncDetail: { failing: 0 } });
    job('forge:rep_1');
    expect(sync.view().sync).toBe('synced');
  });

  it('L22 AC 31: the oldest success of all, and none while one job never succeeded', () => {
    job('catalogue:models.dev', { success: T0 });
    job('forge:rep_1', { success: T0 + 5 * MINUTE, state: 'failing' });
    expect(sync.view().syncDetail).toMatchObject({
      lastSuccessAt: new Date(T0).toISOString(),
      failing: 1,
    });
    job('forge:rep_2', { success: null, state: 'failing', network: 1 });
    expect(sync.view().syncDetail).toMatchObject({ lastSuccessAt: null, failing: 1 });
  });

  it('L22 AC 15: starts what is due, and nothing again for 30 seconds', () => {
    job('catalogue:models.dev');
    job('forge:rep_1', { started: T0 - SYNC_NOW_MS + 1 });
    job('forge:rep_2', { started: T0 - SYNC_NOW_MS });
    expect(sync.now()).toEqual({ started: 2 });
    expect(asked).toEqual([
      { kind: 'catalogue', ids: ['catalogue:models.dev'] },
      { kind: 'forge', ids: ['forge:rep_2'] },
    ]);
    t.clock.set(T0 + SYNC_NOW_MS - 1);
    // Only the job that ran before the first request is due by now.
    expect(sync.now()).toEqual({ started: 1 });
    expect(asked.at(-1)).toEqual({ kind: 'forge', ids: ['forge:rep_1'] });
    expect(sync.now()).toEqual({ started: 0 });
    t.clock.set(T0 + SYNC_NOW_MS);
    expect(sync.now(['catalogue'])).toEqual({ started: 1 });
  });

  it('asks an owner again when it started nothing', () => {
    job('forge:rep_1');
    refuses = true;
    expect(sync.now()).toEqual({ started: 0 });
    refuses = false;
    expect(sync.now()).toEqual({ started: 1 });
  });
});
