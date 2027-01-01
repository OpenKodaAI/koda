import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import Database from 'better-sqlite3';
import { SchemaHeadSchema, type Backup, type BackupKind } from '@koda/contracts/entities/storage';
import { backupRead, type Db, type EventStore, type KernelMeta } from '../db';
import { KodaError, toIso, type Clock } from '../kernel';
import { fsyncDir } from './blob-files';
import { emitEvent } from './emit';
import type { StorageLayout } from './layout';
import type { DiskMonitor } from './ports';
import type { WholeFile } from './whole-file';

export interface BackupFile extends Backup {
  path: string;
  createdAtMs: number;
}

export interface Backups {
  /** Newest first (L02 `storage.listBackups`). */
  list(): BackupFile[];
  find(id: string): BackupFile | undefined;
  /** `VACUUM INTO` a new backup of `kind`; applies the daily retention after a daily one. */
  create(kind: 'manual' | 'daily' | 'pre-restore' | 'pre-import'): Promise<BackupFile>;
  /** Deletes the file and writes `storage.backup_deleted` (audit). */
  remove(id: string): { freedBytes: number };
  oldestDaily(): number | null;
  oldestUndo(): number | null;
}

/** `20260101T000000000Z`, the stamp in backup names (as the pre-migrate backups use). */
export function stampOf(ms: number): string {
  return toIso(ms).replace(/[-:.]/g, '');
}

function parseStamp(name: string): number | undefined {
  const m = /(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z/.exec(name);
  if (m) {
    const [y, mo, d, h, mi, s, ms] = m.slice(1).map(Number) as number[];
    return Date.UTC(y ?? 0, (mo ?? 1) - 1, d ?? 1, h, mi, s, ms);
  }
  // A name with nothing but a date (daily ones before R5721) does not say when it was made.
  return undefined;
}

function kindOf(dir: 'pre-migrate' | 'daily' | 'manual' | 'root', name: string): BackupKind | null {
  if (!name.endsWith('.db')) return null;
  if (dir === 'pre-migrate' || dir === 'daily') return dir;
  if (dir === 'manual') {
    if (name.startsWith('pre-restore-')) return 'pre-restore';
    if (name.startsWith('pre-import-')) return 'pre-import';
    return 'manual';
  }
  if (name.startsWith('pre-update-')) return 'pre-update';
  if (name.startsWith('rolled-back-')) return 'rolled-back';
  return null;
}

/** Head and binary of a backup file, read through a read-only connection. */
function headOf(path: string): { schemaHead: string; appVersion: string } | undefined {
  let conn: Database.Database | undefined;
  try {
    conn = new Database(path, { readonly: true, fileMustExist: true });
    const row = conn
      .prepare('select id, app_version from schema_migrations order by id desc limit 1')
      .get() as { id: string; app_version: string } | undefined;
    if (!row || !SchemaHeadSchema.safeParse(row.id).success) return undefined;
    return { schemaHead: row.id, appVersion: row.app_version.slice(0, 64) || 'unknown' };
  } catch {
    return undefined;
  } finally {
    conn?.close();
  }
}

/** The backup files under `backups/` (L02 §5.1), newest first; no database needed. */
export function scanBackups(layout: StorageLayout): BackupFile[] {
  const idOf = (path: string) =>
    createHash('sha256').update(relative(layout.backups, path)).digest('hex').slice(0, 32);
  const dirs = [
    ['pre-migrate', layout.preMigrate],
    ['daily', layout.daily],
    ['manual', layout.manual],
    ['root', layout.backups],
  ] as const;
  const found: BackupFile[] = [];
  for (const [key, dir] of dirs) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const kind = entry.isFile() ? kindOf(key, entry.name) : null;
      if (!kind) continue;
      const path = join(dir, entry.name);
      const head = headOf(path);
      if (!head) continue;
      const stat = statSync(path);
      const createdAtMs = parseStamp(entry.name) ?? Math.trunc(stat.mtimeMs);
      found.push({
        id: idOf(path),
        kind,
        bytes: stat.size,
        ...head,
        createdAt: toIso(createdAtMs),
        createdAtMs,
        path,
      });
    }
  }
  return found.sort((x, y) => y.createdAtMs - x.createdAtMs);
}

/** Database backups (L02 §5.7, §5.8). Ids are opaque tokens, never paths. */
export function createBackups(deps: {
  db: Db;
  clock: Clock;
  layout: StorageLayout;
  disk: DiskMonitor;
  meta: KernelMeta;
  events: EventStore;
  keepDaily: () => number;
  wholeFile: WholeFile;
}): Backups {
  const { db, clock, layout, disk, meta, events } = deps;
  const scan = () => scanBackups(layout);

  const oldest = (kinds: readonly BackupKind[]) => {
    const times = scan()
      .filter((b) => kinds.includes(b.kind))
      .map((b) => b.createdAtMs);
    return times.length > 0 ? Math.min(...times) : null;
  };

  return {
    list: scan,
    find: (id) => scan().find((b) => b.id === id),
    async create(kind) {
      disk.assertWritable();
      const now = clock.now();
      const dir = kind === 'daily' ? layout.daily : layout.manual;
      const name = kind === 'daily' ? `${stampOf(now)}.db` : `${kind}-${stampOf(now)}.db`;
      const path = join(dir, name);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      rmSync(path, { force: true });
      await deps.wholeFile(backupRead, { path });
      if (process.platform !== 'win32') chmodSync(path, 0o600);
      fsyncDir(dir);
      const bytes = statSync(path).size;
      db.write((tx) => {
        if (kind === 'manual' || kind === 'daily') meta.set(tx, 'backup.lastAt', toIso(now));
        emitEvent(events, tx, 'storage.backup_created', { kind, bytes });
      });
      if (kind === 'daily') {
        const daily = scan().filter((b) => b.kind === 'daily');
        for (const old of daily.slice(deps.keepDaily())) rmSync(old.path, { force: true });
      }
      const created = scan().find((b) => b.path === path);
      if (!created) throw new KodaError('core.internal', { detail: 'backup unreadable' });
      return created;
    },
    remove(id) {
      const found = scan().find((b) => b.id === id);
      if (!found) throw new KodaError('rpc.not_found', { detail: 'backup' });
      rmSync(found.path, { force: true });
      db.write((tx) =>
        emitEvent(events, tx, 'storage.backup_deleted', { id, kind: found.kind }, 'local-desktop'),
      );
      return { freedBytes: found.bytes };
    },
    oldestDaily: () => oldest(['daily']),
    oldestUndo: () => oldest(['pre-restore', 'pre-import', 'rolled-back']),
  };
}
