import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Db } from '../db';
import type { Clock, Logger } from '../kernel';
import type { KeyedMutex } from './keyed-mutex';
import { blobPath, type StorageLayout } from './layout';
import type { Blobs, FaultPoint } from './ports';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** L02 §4.1: a zero-ref blob is deleted after 24 h. */
export const GC_GRACE_MS = DAY;
/** L02 §5.6, §5.8: backup protection of GC and reconcile lasts at most 8 days. */
export const BACKUP_PROTECTION_CAP_MS = 8 * DAY;
/** L02 §5.6: reconcile never touches a file or temp file younger than 1 h. */
export const RECONCILE_MIN_AGE_MS = HOUR;
/** L02 §5.9: so much of the blobs is read in a week, whatever comes first. */
export const SAMPLE = { blobs: 200, bytes: 512 * 1024 * 1024 } as const;

export interface BlobMaintenance {
  /** `blobs.gc`: deletes zero-ref blobs past the grace, file first, then row. */
  gc(): Promise<number>;
  /** `blobs.reconcile`: row-less files and old temp files removed; row without file → `missing`. */
  reconcile(): Promise<{ removedFiles: number; markedMissing: number }>;
  /**
   * Reads some blobs again, those that follow `start` (0 to 1) in the order of their hashes, and
   * marks what is lost (L02 §5.9). How many were not what their name says.
   */
  sample(start: number): Promise<number>;
  /** Boot: empties `blobs/.tmp/` and `tmp/` (L02 §5.1, AC 9). */
  sweepAtBoot(): void;
}

export interface BackupTimes {
  /** Creation time of the oldest kept daily backup, or `null` (GC protection, §5.8). */
  oldestDaily(): number | null;
  /** Oldest kept `pre-restore`, `pre-import` or `rolled-back` backup, or `null` (§5.6). */
  oldestUndo(): number | null;
}

export function emptyDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true, mode: 0o700 });
}

function* walkFiles(dir: string): Generator<string> {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* walkFiles(path);
    else yield path;
  }
}

export function createBlobMaintenance(deps: {
  db: Db;
  clock: Clock;
  logger: Logger;
  layout: StorageLayout;
  mutex: KeyedMutex;
  backups: BackupTimes;
  verify: Blobs['verify'];
  fault?: FaultPoint;
}): BlobMaintenance {
  const { db, clock, layout, mutex, backups } = deps;
  const fault = deps.fault;
  const c = db.conn;
  const refs = c
    .prepare(
      'select exists(select 1 from blob_refs where blob_id = @id) or exists(select 1 from tool_result_images where blob_id=@id) or exists(select 1 from native_tool_files where blob_id=@id)',
    )
    .pluck();
  const row = c.prepare('select zero_ref_since from blobs where id = ?');

  /** Protected by a kept daily backup: zero-ref only since that backup, within 8 days. */
  function isProtected(zeroRefSince: number): boolean {
    const oldest = backups.oldestDaily();
    if (oldest === null) return false;
    return zeroRefSince > oldest && zeroRefSince > clock.now() - BACKUP_PROTECTION_CAP_MS;
  }

  function expirePreviews(now: number): void {
    const cutoff = now - DAY;
    const stale = c.prepare(
      "select 1 from blob_refs where owner_kind = 'link_preview' and created_at <= ? limit 1",
    );
    if (!stale.get(cutoff)) return;
    db.write(({ conn }) => {
      const released = conn
        .prepare(
          "delete from blob_refs where owner_kind = 'link_preview' and created_at <= ? returning blob_id",
        )
        .pluck()
        .all(cutoff) as string[];
      // The last-reference trigger uses SQLite time. GC measures the grace period on the kernel clock.
      const stamp = conn.prepare(
        'update blobs set zero_ref_since = ? where id = ? and zero_ref_since is not null',
      );
      for (const id of released) stamp.run(now, id);
    });
  }

  return {
    async gc() {
      const now = clock.now();
      expirePreviews(now);
      const candidates = c
        .prepare(
          'select id, zero_ref_since as z from blobs where zero_ref_since is not null and zero_ref_since <= ?',
        )
        .all(now - GC_GRACE_MS) as { id: string; z: number }[];
      let deleted = 0;
      for (const { id, z } of candidates) {
        if (isProtected(z)) continue;
        const hex = id.slice(4);
        await mutex.run(hex, async () => {
          // Re-check in the same tick: a writer may have added a ref meanwhile.
          const current = row.get(id) as { zero_ref_since: number | null } | undefined;
          if (!current || current.zero_ref_since === null || refs.get({ id }) !== 0) return;
          rmSync(blobPath(layout, hex), { force: true });
          // No yield here in production: only an injected fault awaits (review M1 #16).
          if (fault) await fault('gc.afterUnlink');
          // Refs are checked again in the delete itself: a ref added since keeps the row, now
          // without its file (`missing`, as reconcile would find it) instead of failing on the
          // `ON DELETE RESTRICT` of `blob_refs`.
          const gone = db.write(({ conn }) => {
            const removed = conn
              .prepare(
                'delete from blobs where id = ? and not exists (select 1 from blob_refs where blob_id = ?)',
              )
              .run(id, id).changes;
            if (removed === 0) {
              conn.prepare("update blobs set status = 'missing' where id = ?").run(id);
            }
            return removed > 0;
          });
          if (gone) deleted++;
        });
      }
      return deleted;
    },
    async reconcile() {
      const now = clock.now();
      const undo = backups.oldestUndo();
      const protectFrom = undo === null ? now : Math.max(undo, now - BACKUP_PROTECTION_CAP_MS);
      const cutoff = Math.min(now - RECONCILE_MIN_AGE_MS, protectFrom);
      let removedFiles = 0;
      for (const path of walkFiles(layout.blobsTmp)) {
        if (statSync(path).mtimeMs < now - RECONCILE_MIN_AGE_MS) {
          rmSync(path, { force: true });
          removedFiles++;
        }
      }
      for (const path of walkFiles(layout.blobsSha)) {
        const hex = basename(path);
        if (!/^[0-9a-f]{64}$/.test(hex)) continue;
        await mutex.run(hex, () => {
          if (row.get(`blb_${hex}`)) return;
          if (!existsSync(path) || statSync(path).mtimeMs >= cutoff) return;
          rmSync(path, { force: true });
          removedFiles++;
        });
      }
      let markedMissing = 0;
      const ids = c.prepare("select id from blobs where status = 'ok'").pluck().all() as string[];
      for (const id of ids) {
        const hex = id.slice(4);
        await mutex.run(hex, () => {
          if (existsSync(blobPath(layout, hex))) return;
          db.write(({ conn }) =>
            conn.prepare("update blobs set status = 'missing' where id = ?").run(id),
          );
          markedMissing++;
        });
      }
      return { removedFiles, markedMissing };
    },
    async sample(start) {
      const page = c.prepare<[string, number], { id: string; size: number }>(
        "select id, size_bytes as size from blobs where status = 'ok' and id >= ? order by id limit ?",
      );
      const from = Math.floor(start * 0x1_0000_0000);
      const first = page.all(`blb_${from.toString(16).padStart(8, '0')}`, SAMPLE.blobs);
      // The hashes are even over their range, so the ones after any point are as good as drawn.
      const rest = page.all('', SAMPLE.blobs - first.length);
      const chosen = new Map([...first, ...rest].map(({ id, size }) => [id, size]));
      let bytes = 0;
      let lost = 0;
      for (const [id, size] of chosen) {
        if (bytes >= SAMPLE.bytes) break;
        bytes += size;
        if ((await deps.verify(id)) !== 'ok') lost += 1;
      }
      return lost;
    },
    sweepAtBoot() {
      emptyDir(layout.blobsTmp);
      emptyDir(layout.tmp);
    },
  };
}
