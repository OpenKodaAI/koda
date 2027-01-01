import { clearRuntimeInstalls, compactRead, copyRead } from '../db';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  type Dirent,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import Database from 'better-sqlite3';
import type { ArchiveManifest } from '@koda/contracts/entities/storage';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import { vectorCorpora, vectorTable } from '../db';
import { KodaError, toIso, type Clock, type IdGenerator } from '../kernel';
import { fsyncDir } from './blob-files';
import { blobHex, blobPath, type StorageLayout } from './layout';
import type { Blobs, JobContext, ImportSanitizer } from './ports';
import type { WholeFile } from './whole-file';
import { writeZip, type ZipSource } from './zip-write';

/** L02 §5.10: tables emptied in the exported copy (storage-secrets #6). */
export const EXPORT_EMPTIED_TABLES = [
  'secrets',
  'vault_keys',
  'idempotency_keys',
  'change_feed',
  'processes',
  'remote_devices',
  'remote_pairings',
  'remote_push_subscriptions',
  'remote_blocks',
  'bridge_pairings',
  'bridge_codes',
  'bridge_replies',
  'bridge_inbox',
  'bridge_cursors',
  'secure_forms',
  'device_settings',
  'event_cursors',
  'notification_log',
  // What a Core keeps as the host of a desktop (L24b §2.7). It has no meaning on another machine.
  'link_state',
  'link_tombstones',
  'link_dedupe',
  'deferred_home_calls',
  'worker_results',
  'host_oauth_grants',
  'host_vault',
  'autonomy_state',
  'link_installs',
  'install_tombstones',
  'link_runs',
  'link_sessions',
  'link_templates',
  'link_automation_runs',
] as const;

/** L02 §5.10: `kernel_meta` keys removed from the exported copy (storage-secrets #14). */
export const EXPORT_REMOVED_META_KEYS = [
  'guardrail.anchor',
  'vault.unlockAttempts',
  'import.lastReport',
  // It speaks of the clock of the computer that wrote it (L18 §5.3).
  'automations.clockMark',
];

function tableCounts(conn: Database.Database): Record<string, number> {
  const tables = tablesOf(conn);
  const indexes = new Set<string>();
  if (tables.includes('embedding_spaces')) {
    const ids = conn.prepare<[], string>('select id from embedding_spaces').pluck().iterate();
    for (const id of ids) {
      for (const corpus of vectorCorpora) indexes.add(vectorTable(corpus, id));
    }
  }
  // Each vector has exactly one rowid entry even when the native module is absent.
  return Object.fromEntries(
    tables.map((name) => {
      const source = indexes.has(name) ? name + '_rowids' : name;
      const count = conn
        .prepare<[], number>(`select count(*) from "${source.replaceAll('"', '""')}"`)
        .pluck()
        .get();
      if (count === undefined) throw new KodaError('db.corrupt');
      return [name, count];
    }),
  );
}

export function tablesOf(conn: Database.Database): string[] {
  return conn
    .prepare(
      // `_` is a LIKE wildcard: escaped, so only SQLite's own `sqlite_` tables are left out.
      "select name from sqlite_schema where type = 'table' and name not like 'sqlite\\_%' escape '\\' order by name",
    )
    .pluck()
    .all() as string[];
}

/**
 * Fails `storage.invalid_destination` for a path inside the data dir or in a missing folder. Both
 * sides are the OS's own real path (`realpathSync.native`): the JavaScript `realpathSync` follows
 * links but keeps a Windows 8.3 short name (`RUNNER~1`) and the case as typed, so a destination
 * written that way would not compare equal to the data dir.
 */
export function checkDestination(dataDir: string, dest: string): void {
  const parent = dirname(resolve(dest));
  if (!existsSync(parent)) throw new KodaError('storage.invalid_destination');
  const real = realpathSync.native(parent);
  const root = realpathSync.native(dataDir);
  if (real === root || real.startsWith(root + sep)) {
    throw new KodaError('storage.invalid_destination');
  }
}

/**
 * Builds the exported database in `dir` (L02 §5.10, core#36): `VACUUM INTO`, empty the excluded
 * tables with `secure_delete`, then `VACUUM` again so no freed page keeps old content.
 */
export async function buildExportDb(
  wholeFile: WholeFile,
  dir: string,
  extraTables: readonly string[],
  temporary?: ImportSanitizer,
): Promise<string> {
  const file = join(dir, 'koda.db');
  await wholeFile(copyRead, { path: file });
  const conn = new Database(file);
  try {
    conn.pragma('trusted_schema = OFF');
    conn.pragma('journal_mode = DELETE');
    conn.pragma('secure_delete = ON');
    const present = new Set(tablesOf(conn));
    conn.transaction(() => {
      clearRuntimeInstalls(conn);
      temporary?.sanitize(conn);
      for (const table of new Set([...EXPORT_EMPTIED_TABLES, ...extraTables])) {
        if (present.has(table)) conn.prepare(`delete from "${table}"`).run();
      }
      conn.prepare("delete from jobs where not (status = 'queued' and portable = 1)").run();
      const del = conn.prepare('delete from kernel_meta where key = ?');
      for (const key of EXPORT_REMOVED_META_KEYS) del.run(key);
    })();
  } finally {
    conn.close();
  }
  await wholeFile(compactRead, { path: file });
  return file;
}

/** An agent can delete what is listed here at any time. A folder that is there but closed is told. */
function* workspaceFiles(
  root: string,
  base: string,
  unread: Set<string>,
): Generator<{ file: string; rel: string }> {
  let entries: Dirent[];
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    if (existsSync(root)) unread.add(root);
    return;
  }
  for (const entry of entries) {
    const file = join(root, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) yield* workspaceFiles(file, base, unread);
    else if (entry.isFile()) yield { file, rel: relative(base, file).split(sep).join('/') };
  }
}

export interface ExportDeps {
  wholeFile: WholeFile;
  clock: Clock;
  ids: IdGenerator;
  layout: StorageLayout;
  appVersion: string;
  schemaHead: () => string;
  extraExcludedTables: () => readonly string[];
  temporary?: ImportSanitizer;
  workspaceFolder: () => Promise<string>;
  /** Marks a file of the store that turned out to be damaged (L02 §4.1). */
  blobs: Pick<Blobs, 'verify'>;
}

/**
 * The `storage.export` job (L02 §5.10): writes `dest` and returns its size. A damaged file of the
 * store stays out of the archive, because no import takes one with it (R5719), and so does a file of
 * an agent that cannot be read (R5749). The last progress of the job, `left_out`, says how many there
 * were.
 */
export async function runExport(
  deps: ExportDeps,
  args: { dest: string; includeWorkspaceFiles: boolean },
  ctx: JobContext,
): Promise<number> {
  const { layout } = deps;
  checkDestination(layout.root, args.dest);
  const dir = join(layout.tmp, `export-${deps.ids.ulid()}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const part = `${args.dest}.part`;
  try {
    ctx.setProgress({ done: 0, total: null, phase: 'database' });
    const dbFile = await buildExportDb(
      deps.wholeFile,
      dir,
      deps.extraExcludedTables(),
      deps.temporary,
    );
    const conn = new Database(dbFile, { readonly: true });
    let counts: Record<string, number>;
    let blobIds: string[];
    try {
      counts = tableCounts(conn);
      blobIds = conn
        .prepare(
          "select id from blobs b where status='ok' and exists(select 1 from blob_refs r where r.blob_id=b.id)",
        )
        .pluck()
        .all() as string[];
    } finally {
      conn.close();
    }
    const sources: ZipSource[] = [{ name: 'db/koda.db', file: dbFile }];
    for (const id of blobIds) {
      const hex = blobHex(id);
      const file = hex ? blobPath(layout, hex) : undefined;
      if (!hex || !file || !existsSync(file)) continue;
      const name = `blobs/sha256/${hex.slice(0, 2)}/${hex.slice(2, 4)}/${hex}`;
      sources.push({ name, file, sha256: hex });
    }
    const unread = new Set<string>();
    if (args.includeWorkspaceFiles) {
      const agents = join(await deps.workspaceFolder(), 'agents');
      for (const { file, rel } of workspaceFiles(agents, agents, unread)) {
        sources.push({ name: `workspace/agents/${rel}`, file, mayBeGone: true });
      }
    }
    ctx.setProgress({ done: 0, total: sources.length, phase: 'writing' });
    rmSync(part, { force: true });
    // The manifest goes last, built from the bytes as written (review M1 #18): a workspace file
    // an agent edits mid-export cannot leave a hash that disagrees with the archive.
    const createdAt = toIso(deps.clock.now());
    let damaged: string[] = [];
    await writeZip(part, sources, (written) => {
      const names = new Set(written.map(({ name }) => name));
      const out = sources.filter(({ name }) => !names.has(name));
      damaged = out.flatMap(({ sha256 }) => (sha256 === undefined ? [] : [`blb_${sha256}`]));
      // One that an agent deleted meanwhile is not missing.
      for (const { file, mayBeGone } of out)
        if (mayBeGone && file !== undefined && existsSync(file)) unread.add(file);
      const manifest: ArchiveManifest = {
        format: 1,
        appVersion: deps.appVersion,
        contractVersion: CONTRACT_VERSION,
        schemaHead: deps.schemaHead(),
        createdAt,
        counts,
        entries: written.map((w) => ({ path: w.name, sha256: w.sha256, bytes: w.bytes })),
      };
      return { name: 'manifest.json', bytes: new TextEncoder().encode(JSON.stringify(manifest)) };
    });
    renameSync(part, args.dest);
    fsyncDir(dirname(args.dest));
    // The archive is whole without them. One that cannot be looked at now keeps its state.
    for (const id of damaged) await deps.blobs.verify(id).catch(() => undefined);
    const leftOut = damaged.length + unread.size;
    if (leftOut > 0) ctx.setProgress({ done: leftOut, total: sources.length, phase: 'left_out' });
    return statSync(args.dest).size;
  } finally {
    rmSync(part, { force: true });
    rmSync(dir, { recursive: true, force: true });
  }
}
