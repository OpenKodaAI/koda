import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import {
  RESTORE_REQUEST_FILE,
  RestoreRequestSchema,
  type RestoreRequest,
} from '@koda/contracts/restore-request';
import { defaultFreeDiskBytes } from '../db';
import { KodaError, WentBack, type Logger } from '../kernel';
import { stampOf } from './backups';
import { fsyncDir } from './blob-files';
import type { StorageLayout } from './layout';
import { stageNext } from './replace';
import { keepCurrent, readAvailable } from './restore-files';

export type GoBack = Extract<RestoreRequest, { op: 'go-back' }>;

/** `kernel_meta` of the database that a request put in place: which request it was. */
const DONE = 'goBack.request';
const SPARE = 64 * 1024 * 1024;

/** What main asked for. `invalid`: a file that is no request. */
export function readRequest(layout: StorageLayout): RestoreRequest | 'invalid' | undefined {
  const file = join(layout.root, RESTORE_REQUEST_FILE);
  if (!existsSync(file)) return undefined;
  try {
    const parsed = RestoreRequestSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    return parsed.success ? parsed.data : 'invalid';
  } catch {
    return 'invalid';
  }
}

export function consumeRequest(layout: StorageLayout): void {
  rmSync(join(layout.root, RESTORE_REQUEST_FILE), { force: true });
  fsyncDir(layout.root);
}

/** The current database gets this name. Main looks for it to know that a request was carried out. */
const keptPath = (layout: StorageLayout, { leaving, requestedAt }: GoBack): string =>
  join(layout.backups, `rolled-back-${leaving}-${stampOf(Date.parse(requestedAt))}.db`);

/**
 * Ends a request that failed (R5747), with the copy that it made: main would tell the person that the
 * earlier data are back. After the commit point nothing failed, and the next start goes on from there.
 */
export function abandonGoBack(layout: StorageLayout): void {
  if (existsSync(layout.replaceMarker)) return;
  const request = readRequest(layout);
  try {
    if (request === undefined || request === 'invalid' || request.op !== 'go-back') return;
    const kept = keptPath(layout, request);
    for (const path of [kept, `${kept}-wal`]) rmSync(path, { force: true });
  } finally {
    consumeRequest(layout);
  }
}

function isDone(layout: StorageLayout, request: GoBack): boolean {
  const raw = readAvailable(layout.db, (conn) =>
    conn.prepare('select value from kernel_meta where key = ?').pluck().get(DONE),
  );
  return raw === JSON.stringify(request.requestedAt);
}

/**
 * "Go back" (L29 §5.5, R5289), up to the staged copy. The request stays on the disk until the end of
 * it, so a cut at any step is followed by the same steps again: the copy of the current database
 * gets its name from the request, and a request that is carried out is known by its mark in the
 * database. Only a failure ends it, because the same failure would come back at every start.
 */
export function stageGoBack(
  layout: StorageLayout,
  request: GoBack,
  deps: { logger: Logger; now: number; freeDiskBytes?: (dir: string) => number | undefined },
): boolean {
  // Cut after the commit point. The replacement comes next, and `settleGoBack` after it.
  if (existsSync(layout.replaceMarker) || isDone(layout, request)) return false;
  const source = join(layout.backups, request.backup);
  if (!existsSync(source)) throw new KodaError('update.no_recovery', { detail: 'no such copy' });
  const current = existsSync(layout.db) ? statSync(layout.db).size : 0;
  const needed = Math.ceil((current + statSync(source).size) * 1.1) + SPARE;
  const free = (deps.freeDiskBytes ?? defaultFreeDiskBytes)(layout.root);
  if (free !== undefined && free < needed)
    throw new KodaError('storage.disk_full', { params: { needed, free } });
  stageNext(layout, source);
  const conn = new Database(layout.next, { fileMustExist: true });
  try {
    conn.pragma('trusted_schema = OFF');
    conn.pragma('journal_mode = DELETE');
    conn
      .prepare('insert or replace into kernel_meta (key, value, updated_at) values (?, ?, ?)')
      .run(DONE, JSON.stringify(request.requestedAt), deps.now);
  } finally {
    conn.close();
  }
  keepCurrent(layout, keptPath(layout, request));
  deps.logger.info('go back staged', { leaving: request.leaving });
  return true;
}

/**
 * After the replacement and before the database opens. The version that the person leaves would
 * change the database again, so it ends here (exit code 76), at this start and at every later one: the
 * request goes only when another version starts, or when main deletes it.
 */
export function settleGoBack(
  layout: StorageLayout,
  deps: { appVersion: string; known: ReadonlySet<string>; logger: Logger },
): void {
  const request = readRequest(layout);
  if (request === undefined || request === 'invalid' || request.op !== 'go-back') return;
  if (!isDone(layout, request)) {
    deps.logger.warn('go back ignored', { reason: 'another replacement came first' });
    consumeRequest(layout);
    return;
  }
  const applied = readAvailable(
    layout.db,
    (conn) => conn.prepare('select id from schema_migrations').pluck().all() as string[],
  );
  const wouldChange = [...deps.known].some((id) => !applied?.includes(id));
  if (request.leaving === deps.appVersion && wouldChange) throw new WentBack();
  consumeRequest(layout);
}
