import { mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';

export function clearRuntimeInstalls(conn: Database.Database) {
  const present = conn.prepare("select 1 from sqlite_schema where type='table' and name=?");
  for (const name of [
    'mcp_runtimes',
    'mcp_runtime_failures',
    'runtime_installs',
    'skill_materializations',
    'skill_external_edits',
    'cli_attachment_copies',
  ]) {
    if (present.get(name)) conn.prepare('delete from ' + name).run();
  }
}

const STAGING = '.staging-';

/** `VACUUM INTO`. A reader refuses statements that write, and this one writes another file. */
export function vacuumInto(source: Database.Database, file: string) {
  const guarded = source.pragma('query_only', { simple: true }) === 1;
  if (guarded) source.pragma('query_only = OFF');
  try {
    source.prepare('VACUUM INTO ?').run(file);
  } finally {
    if (guarded) source.pragma('query_only = ON');
  }
}

/** A crash during sanitation must not publish an executable path to the backup list. */
export function backupCopy(source: Database.Database, path: string) {
  // One copy is made at a time, so another staging folder is what a cut left behind.
  for (const name of readdirSync(dirname(path)))
    if (name.startsWith(STAGING))
      rmSync(join(dirname(path), name), { recursive: true, force: true });
  const temp = mkdtempSync(join(dirname(path), STAGING));
  const file = join(temp, 'copy');
  try {
    vacuumInto(source, file);
    const copy = new Database(file, { fileMustExist: true });
    try {
      copy.pragma('trusted_schema=OFF');
      copy.pragma('journal_mode=DELETE');
      copy.pragma('secure_delete=ON');
      copy.transaction(() => clearRuntimeInstalls(copy))();
    } finally {
      copy.close();
    }
    renameSync(file, path);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
