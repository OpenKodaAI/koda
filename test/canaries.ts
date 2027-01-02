import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { enableVectors } from '../src/core/db/vectors';
import { onceFree } from '../src/core/kernel/testing';
import type { RecordedRequest } from './fake-provider-http';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const CHUNK_BYTES = 64 * 1024;

export function makeCanary(): string {
  const suffix = Array.from(randomBytes(24), (byte) => BASE32[byte & 31]).join('');
  return 'KODA-CANARY-' + suffix;
}

export interface CanaryScenario {
  /** All inputs originate from synthetic test fixtures. Never pass a host profile here. */
  markers: readonly string[];
  providerKeys?: readonly string[];
  roots?: readonly string[];
  /** Names of folders in the roots that hold the memory of a process on purpose. */
  memory?: readonly string[];
  requests?: readonly RecordedRequest[];
  payloads?: readonly unknown[];
}

function patterns(value: string): Buffer[] {
  const raw = Buffer.from(value);
  const digest = createHash('sha256').update(raw).digest('hex');
  const bytes = [raw, Buffer.from(value, 'utf16le'), Buffer.from(digest)];
  // Exclude only the boundary characters that depend on adjacent, unknown bytes.
  for (let prefix = 0; prefix < 3; prefix += 1) {
    const aligned = Buffer.concat([Buffer.alloc(prefix), raw]).toString('base64');
    const first = Math.ceil((prefix * 8) / 6);
    const end = Math.floor(((prefix + raw.length) * 8) / 6);
    const fragment = aligned.slice(first, end);
    if (fragment.length >= 8) bytes.push(Buffer.from(fragment));
  }
  return bytes;
}

function isExpectedAuth(name: string, value: unknown, keys: readonly string[]) {
  if (typeof value !== 'string') return false;
  const lower = name.toLowerCase();
  if (lower === 'authorization') return keys.some((key) => value === 'Bearer ' + key);
  return (lower === 'x-api-key' || lower === 'x-goog-api-key') && keys.includes(value);
}

type Check = (bytes: Buffer | string, location: string) => void;

function checkRequests(
  requests: readonly RecordedRequest[],
  keys: readonly string[],
  check: Check,
) {
  for (const request of requests) {
    const headers = Object.entries(request.headers).filter(
      ([name, value]) => !isExpectedAuth(name, value, keys),
    );
    check(JSON.stringify({ ...request, headers }), 'request');
  }
}

function checkPayload(payload: unknown, check: Check) {
  if (payload instanceof Uint8Array) check(Buffer.from(payload), 'payload');
  else if (typeof payload === 'string') check(payload, 'payload');
  else {
    const serialized = JSON.stringify(payload, (_key, item: unknown) =>
      typeof item === 'bigint' ? String(item) : item,
    );
    if (serialized !== undefined) check(serialized, 'payload');
  }
}

function checkDatabase(path: string, check: Check) {
  // A value may straddle separate overflow pages in the raw database or WAL.
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    enableVectors(db);
    const tables = db
      .prepare("select name from sqlite_schema where type='table' and name not like 'sqlite_%'")
      .pluck();
    for (const name of tables.all() as string[]) {
      const rows = db.prepare('select * from "' + name.replaceAll('"', '""') + '"').raw();
      for (const row of rows.iterate() as Iterable<unknown[]>) {
        for (const cell of row) {
          if (typeof cell === 'string' || Buffer.isBuffer(cell)) check(cell, 'database');
        }
      }
    }
  } finally {
    db.close();
  }
}

function checkFile(path: string, overlap: number, check: Check) {
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const fd = openSync(path, flags);
  try {
    if (!fstatSync(fd).isFile()) return;
    const bytes = Buffer.alloc(CHUNK_BYTES + overlap);
    let previous = 0;
    for (;;) {
      // Windows lets nobody read what SQLite has locked, and a Core that a test ended at once has
      // readers that close after it.
      const n = onceFree(() => readSync(fd, bytes, previous, CHUNK_BYTES, null));
      if (!n) return;
      const chunk = bytes.subarray(0, previous + n);
      check(chunk, 'file');
      previous = Math.min(overlap, chunk.length);
      chunk.copy(bytes, 0, chunk.length - previous);
    }
  } finally {
    closeSync(fd);
  }
}

function checkTree(
  path: string,
  overlap: number,
  check: Check,
  memory: readonly string[] | undefined,
) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat || stat.isSymbolicLink()) return;
  check(basename(path), 'file');
  if (stat.isDirectory()) {
    if (memory?.includes(basename(path))) return;
    for (const name of readdirSync(path)) checkTree(join(path, name), overlap, check, memory);
  } else if (stat.isFile()) {
    if (basename(path) === 'koda.db' && stat.size > 0) checkDatabase(path, check);
    // Which file it is, without the folders above it: a marker can be in one of their names.
    checkFile(path, overlap, (bytes) =>
      check(bytes, `file ${basename(dirname(path))}/${basename(path)}`),
    );
  }
}

export function assertCanaryFreeSync(scenario: CanaryScenario): void {
  const keys = scenario.providerKeys ?? [];
  const values = new Set([...scenario.markers, ...keys]);
  if (values.size === 0 || values.has('')) throw new Error('L28 I2: missing synthetic marker');
  const needles = Array.from(values).flatMap(patterns);
  const overlap = Math.max(...needles.map((needle) => needle.length)) - 1;
  const check: Check = (input, location) => {
    const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
    if (needles.some((needle) => bytes.includes(needle))) {
      throw new Error('L28 I2: synthetic marker in ' + location);
    }
  };
  checkRequests(scenario.requests ?? [], keys, check);
  for (const payload of scenario.payloads ?? []) checkPayload(payload, check);
  for (const path of scenario.roots ?? []) checkTree(path, overlap, check, scenario.memory);
}

/** Isolate overlapping test Cores. The key name reveals nothing about the marker. */
export function inProcessScenario(dataDir: string, records: unknown[]) {
  const name = 'KODA_FIXTURE_PARENT_' + randomBytes(10).toString('hex');
  const parent = makeCanary();
  const passphrase = makeCanary();
  process.env[name] = parent;
  const release = () => {
    delete process.env[name];
  };
  let finished = false;
  return {
    passphrase,
    release,
    finish() {
      if (finished) return;
      finished = true;
      release();
      assertCanaryFreeSync({
        markers: [parent, passphrase],
        roots: [dataDir],
        payloads: [records],
      });
    },
  };
}

export async function assertCanaryFree(scenario: CanaryScenario): Promise<void> {
  assertCanaryFreeSync(scenario);
}
