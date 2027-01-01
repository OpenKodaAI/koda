import type Database from 'better-sqlite3';
import type { ImportReport } from '@koda/contracts/entities/storage';
import { EXPORT_EMPTIED_TABLES } from './export';

type Item = ImportReport['disabled'][number];

/**
 * The part of `import.sanitize` (L02 §5.10) that storage owns, run in the sanitizing transaction
 * of `koda.db.next` on top of the owners' sanitizers. An archive is untrusted input: it may not
 * be one Koda wrote, so nothing an export leaves out is taken from it as found (review M1 #3, #4):
 *
 * - every trust is cleared (L03 §5.13): `trusted_folders` and the user rows of `media_allowlist`;
 * - the tables an export empties are emptied again (a crafted archive can carry `vault_keys`,
 *   `secrets` or `idempotency_keys` rows). `sealNext` already removed the archive's metadata.
 * - every `jobs` row is deleted: nothing queued in an archive runs (M1 has no portable job kind;
 *   the first one brings an allow-list with re-validated payloads).
 *
 * Each table is touched only where it exists (any known head). Returns the report rows.
 */
export function clearImported(conn: Database.Database, has: (table: string) => boolean): Item[] {
  const items: Item[] = [];
  const id = (value: string) => value.slice(0, 256);

  if (has('trusted_folders')) {
    const paths = conn.prepare('select path from trusted_folders').pluck().all() as string[];
    conn.prepare('delete from trusted_folders').run();
    for (const path of paths) {
      items.push({
        kind: 'trusted_folder',
        id: id(path),
        labelKey: 'storage.import.trust_cleared',
      });
    }
  }
  if (has('media_allowlist')) {
    const hosts = conn
      .prepare("select host from media_allowlist where source = 'user'")
      .pluck()
      .all() as string[];
    conn.prepare("delete from media_allowlist where source = 'user'").run();
    for (const host of hosts) {
      items.push({ kind: 'media_host', id: id(host), labelKey: 'storage.import.media_removed' });
    }
  }
  if (has('jobs')) {
    const jobs = conn.prepare('select id, kind from jobs').all() as { id: string; kind: string }[];
    conn.prepare('delete from jobs').run();
    for (const job of jobs) {
      items.push({ kind: 'job', id: id(job.id), labelKey: 'storage.import.job_removed' });
    }
  }
  for (const table of EXPORT_EMPTIED_TABLES) {
    if (!has(table)) continue;
    if (conn.prepare(`delete from "${table}"`).run().changes > 0) {
      items.push({ kind: 'table', id: table, labelKey: 'storage.import.table_emptied' });
    }
  }
  return items;
}
