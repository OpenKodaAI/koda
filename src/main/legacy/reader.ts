import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  opendirSync,
  realpathSync,
  type BigIntStats,
} from 'node:fs';
import { join, relative } from 'node:path';
import { Budget, MAX_FILES, MAX_INPUT, valid } from './bytes';
import { StorageSnapshot } from './local-storage';
import { manifest, replay } from './log';
import { readTable } from './table';

function stat(path: string) {
  return lstatSync(path, { bigint: true });
}

function unchanged(expected: BigIntStats, current: BigIntStats) {
  valid(
    expected.dev === current.dev &&
      expected.ino === current.ino &&
      expected.ctimeNs === current.ctimeNs &&
      expected.size === current.size,
  );
}

function enumerate(path: string) {
  const dir = opendirSync(path);
  const names = new Set<string>();
  try {
    for (let item = dir.readSync(); item; item = dir.readSync()) {
      names.add(item.name);
      valid(names.size <= MAX_FILES);
    }
    return names;
  } finally {
    dir.closeSync();
  }
}

class Snapshot {
  readonly names: Set<string>;
  private readonly folder: string;
  private readonly stamps = new Map<string, BigIntStats>();
  private remaining = MAX_INPUT;

  constructor(profile: string) {
    const root = realpathSync.native(profile);
    const storage = join(root, 'Local Storage');
    this.folder = join(storage, 'leveldb');
    for (const path of [root, storage, this.folder]) {
      const entry = stat(path);
      valid(entry.isDirectory() && relative(path, realpathSync.native(path)) === '');
      this.stamps.set(path, entry);
    }
    this.names = enumerate(this.folder);
  }

  file(name: string, limit = MAX_INPUT) {
    valid(this.names.has(name));
    const path = join(this.folder, name);
    const before = stat(path);
    valid(before.isFile() && before.nlink === 1n && before.size <= Math.min(this.remaining, limit));
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      unchanged(before, fstatSync(fd, { bigint: true }));
      valid(relative(path, realpathSync.native(path)) === '');
      const bytes = Buffer.alloc(Number(before.size));
      this.remaining -= bytes.length;
      let cursor = 0;
      while (cursor < bytes.length) {
        const n = readSync(fd, bytes, cursor, bytes.length - cursor, cursor);
        valid(n > 0);
        cursor += n;
      }
      unchanged(before, fstatSync(fd, { bigint: true }));
      this.stamps.set(path, before);
      return bytes;
    } finally {
      closeSync(fd);
    }
  }

  verify() {
    for (const [path, stamp] of this.stamps) unchanged(stamp, stat(path));
  }
}

function idOf(name: string, pattern: RegExp) {
  const match = pattern.exec(name);
  if (!match) return;
  const id = Number(match[1]);
  valid(Number.isSafeInteger(id));
  return id;
}

export function readLegacySnapshot(profile: string) {
  try {
    const snapshot = new Snapshot(profile);
    const current = snapshot.file('CURRENT', 64).toString('latin1');
    valid(/^MANIFEST-\d{6,16}\n$/.test(current));
    const budget = new Budget();
    const version = manifest(snapshot.file(current.slice(0, -1)), budget);
    const selected = new StorageSnapshot();
    const tables = new Set(version.tables.keys());
    const logs = new Set<number>();
    for (const name of snapshot.names) {
      const id = idOf(name, /^(\d{6,16})\.(?:ldb|sst)$/);
      if (id !== undefined && version.tables.has(id)) {
        valid(tables.delete(id));
        const data = snapshot.file(name);
        valid(data.length === version.tables.get(id));
        readTable(data, budget, selected.visit);
      }
      const log = idOf(name, /^(\d{6,16})\.log$/);
      if (log !== undefined && (log >= version.log || log === version.previous)) {
        valid(!logs.has(log));
        logs.add(log);
        replay(snapshot.file(name), budget, selected.visit);
      }
    }
    valid(
      !tables.size &&
        (!version.log || logs.has(version.log)) &&
        (!version.previous || logs.has(version.previous)),
    );
    snapshot.verify();
    return selected.result();
  } catch {
    return null;
  }
}
