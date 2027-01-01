import { createHash } from 'node:crypto';
import { KodaError } from '../kernel';
import type { Git } from './commands';
import { invalid } from './policy';

const MAX_FILES = 5_000;
const MAX_BYTES = 1_000_000;
const MAX_CANDIDATES = MAX_FILES + 1;
const MAX_GROUP_BYTES = 512 * 1024;
const BATCH_BYTES = 8 * MAX_BYTES;
const RECORD_BYTES = 4096 * 4 + 128;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export function isOid(id: string) {
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(id);
}

interface Options {
  filtered?: boolean;
  allowed?(name: string): boolean | Promise<boolean>;
}
interface Entry {
  name: string;
  oid: string;
}
interface Blob extends Entry {
  size: number;
}
type Tree = Map<string, Blob>;

async function* records(chunks: AsyncIterable<Uint8Array>) {
  let tail: Buffer = Buffer.alloc(0);
  for await (const chunk of chunks) {
    const data = Buffer.concat([tail, chunk]);
    let start = 0;
    for (let end = data.indexOf(0); end !== -1; end = data.indexOf(0, start)) {
      if (end - start > RECORD_BYTES) throw invalid();
      yield utf8.decode(data.subarray(start, end));
      start = end + 1;
    }
    tail = data.subarray(start);
    if (tail.length > RECORD_BYTES) throw invalid();
  }
  if (tail.length) throw invalid();
}

function entry(line: string): Entry | undefined {
  const tab = line.indexOf('\t');
  const [mode, type, oid] = line.substring(0, tab).split(' ');
  if (tab < 0 || !oid || !isOid(oid)) throw invalid();
  if (type !== 'blob' || (mode !== '100644' && mode !== '100755')) return;
  const name = line.slice(tab + 1);
  if (name.length > 4096 || /[\p{Cc}\\:]/u.test(name)) return;
  if (
    name
      .split('/')
      .some((part) => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')
  )
    return;
  return { name, oid };
}

function distinctObjects<T extends Entry>(rows: readonly T[]) {
  return [...new Map(rows.map((row) => [row.oid, row])).values()];
}

function ids(rows: readonly Entry[]) {
  return Buffer.from(rows.map((row) => row.oid + '\n').join(''));
}

async function objectSizes(git: Git, objects: Entry[], options: Options) {
  const bytes = await git.run(['cat-file', '--batch-check'], objects.length * 100, {
    inRepo: true,
    stdin: ids(objects),
  });
  const lines = bytes.toString().split('\n');
  if (lines.length !== objects.length + 1 || lines.at(-1) !== '') throw invalid();
  const result = new Map<string, number>();
  for (const [index, row] of objects.entries()) {
    const [id, type, raw] = lines[index]!.split(' ');
    if (id !== row.oid) throw invalid();
    if (type === 'missing' && options.filtered) continue;
    const size = Number(raw);
    if (type !== 'blob' || !Number.isSafeInteger(size) || size < 0) throw invalid();
    if (size <= MAX_BYTES) result.set(id, size);
  }
  return result;
}

async function sizes(git: Git, group: Entry[], options: Options, tree: Tree) {
  const lengths = await objectSizes(git, distinctObjects(group), options);
  for (const row of group) {
    const size = lengths.get(row.oid);
    if (size === undefined) continue;
    if (tree.size === MAX_FILES) return true;
    tree.set(row.name, { ...row, size });
  }
  return false;
}

async function load(git: Git, rev: string, options: Options) {
  const tree: Tree = new Map();
  const group: Entry[] = [];
  let bytes = 0;
  // ls-tree treats a trailing "--" after --end-of-options as a pathspec.
  const chunks = git.stream(['ls-tree', '-r', '-z', '--full-tree', '--end-of-options', rev], {
    inRepo: true,
  });
  let overflow = false;
  try {
    for await (const record of records(chunks)) {
      const row = entry(record);
      if (!row || (options.allowed && !(await options.allowed(row.name)))) continue;
      group.push(row);
      bytes += Buffer.byteLength(record);
      if (group.length < MAX_CANDIDATES && bytes + RECORD_BYTES <= MAX_GROUP_BYTES) continue;
      bytes = 0;
      if (await sizes(git, group, options, tree)) return { tree, truncated: true, overflow: false };
      group.length = 0;
    }
  } catch (error) {
    if (!(error instanceof KodaError && error.code === 'knowledge.too_large')) throw error;
    overflow = true;
  }
  const truncated = !!group.length && (await sizes(git, group, options, tree));
  return { tree, truncated: truncated || overflow, overflow };
}

async function delta(git: Git, old: string, revision: string, tree: Tree, options: Options) {
  if (old === revision) return { changed: [], removed: [] };
  const prior = await load(git, old, options);
  if (prior.overflow) throw new KodaError('knowledge.too_large');
  const before = prior.tree;
  const args = [
    'diff',
    '--name-status',
    '-z',
    '--no-renames',
    '--no-ext-diff',
    '--no-textconv',
    '--ignore-submodules=all',
    '--end-of-options',
    old,
    revision,
    '--',
  ];
  const changed = new Set<string>();
  let status = false;
  for await (const field of records(git.stream(args, { inRepo: true }))) {
    if (status) {
      if (tree.has(field)) changed.add(field);
    } else if (!/^[ADMT]$/.test(field)) throw invalid();
    status = !status;
  }
  if (status) throw invalid();
  // A change before the 5,000th entry can move an untouched file through the boundary.
  return {
    changed: [...tree.values()].filter(
      (row) => changed.has(row.name) || row.oid !== before.get(row.name)?.oid,
    ),
    removed: [...before.keys()].filter((name) => !tree.has(name)),
  };
}

function* groups(rows: Blob[]) {
  let group: Blob[] = [];
  let bytes = 0;
  for (const row of rows) {
    if (group.length === MAX_FILES || bytes + row.size > BATCH_BYTES) {
      yield group;
      group = [];
      bytes = 0;
    }
    group.push(row);
    bytes += row.size;
  }
  if (group.length) yield group;
}

async function readObjects(git: Git, objects: Blob[]) {
  const cap = objects.reduce((total, row) => total + row.size + 100, 0);
  const data = await git.run(['cat-file', '--batch'], cap, { inRepo: true, stdin: ids(objects) });
  const result = new Map<string, Buffer>();
  let offset = 0;
  for (const { size, oid } of objects) {
    git.signal.throwIfAborted();
    const header = Buffer.from(oid + ' blob ' + size + '\n');
    if (!data.subarray(offset, offset + header.length).equals(header)) throw invalid();
    offset += header.length;
    const bytes = data.subarray(offset, offset + size);
    offset += size;
    const hash = createHash(oid.length === 40 ? 'sha1' : 'sha256')
      .update('blob ' + size + '\0')
      .update(bytes);
    if (data[offset++] !== 10 || hash.digest('hex') !== oid) throw invalid();
    result.set(oid, bytes);
  }
  if (offset !== data.length) throw invalid();
  return result;
}

async function* blobs(git: Git, rows: Blob[]) {
  for (const group of groups(rows)) {
    const objects = await readObjects(git, distinctObjects(group));
    for (const { name, oid, size } of group) {
      git.signal.throwIfAborted();
      const bytes = objects.get(oid);
      if (!bytes || bytes.length !== size) throw invalid();
      yield { name, bytes: objects.size === group.length ? bytes : Buffer.from(bytes) };
    }
  }
}

export async function snapshot(
  git: Git,
  revision: string,
  previous: string | undefined,
  options: Options,
) {
  if (!isOid(revision)) throw invalid();
  const { tree, truncated, overflow } = await load(git, revision, options);
  if (!overflow && previous && isOid(previous) && previous.length === revision.length) {
    try {
      const { changed, removed } = await delta(git, previous, revision, tree, options);
      return { revision, files: blobs(git, changed), removed, truncated };
    } catch (error) {
      if (error instanceof KodaError && error.code === 'knowledge.too_large') {
        return { revision, files: blobs(git, [...tree.values()]), truncated: true };
      }
      // A force push or cache eviction may have removed the old revision. Reconcile all names.
      if (!(error instanceof KodaError && error.code === 'knowledge.repo_invalid')) throw error;
    }
  }
  return { revision, files: blobs(git, [...tree.values()]), truncated };
}
