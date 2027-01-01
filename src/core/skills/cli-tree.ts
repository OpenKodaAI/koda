import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readSync,
  renameSync,
  rmdirSync,
  unlinkSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { ArchiveFile } from '../storage';
import { KodaError } from '../kernel';
import { child, exact, unsafe } from './disk';
import { hash, readVerified } from './files';
import { renderSkill } from './format';
import { authenticate, directoryKey, seal } from './cli-ownership';
import { editRoot, owned } from './cli-root';
import type { Context, Row } from './records';
import type { Checkout } from './cli-store';

function digest(items: { name: string; id: string; executable: boolean }[]) {
  return hash(
    JSON.stringify(items.sort((a, b) => (a.name < b.name ? -1 : a.name === b.name ? 0 : 1))),
  );
}

export function expected(row: Row) {
  return digest([
    { name: 'SKILL.md', id: 'blb_' + hash(renderSkill(row, true)), executable: false },
    ...(row.trusted
      ? row.files.map((file) => ({
          name: file.path,
          id: file.blobId,
          executable: process.platform !== 'win32' && file.executable,
        }))
      : []),
  ]);
}
export function actual(files: ArchiveFile[]) {
  return digest(
    files.map((file) => ({
      name: file.name,
      id: 'blb_' + hash(file.bytes),
      executable: process.platform !== 'win32' && !!(file.mode & 0o111),
    })),
  );
}

export async function tree(ctx: Context, dir: string) {
  exact(dir);
  const files = await ctx.archives.readValidatedFolder(dir, ctx.archives.SKILL_ARCHIVE_LIMITS);
  exact(dir);
  return { files, digest: actual(files) };
}

export async function inspect(ctx: Context, prior: Checkout, physical = prior.dir) {
  owned(ctx, prior.root, prior.dir);
  if (!lstatSync(physical, { throwIfNoEntry: false })) return undefined;
  authenticate(ctx, 'checkout', prior, physical);
  const current = await tree(ctx, physical).catch(() => ({
    // Preserve a tree even when malformed paths or a link make it ineligible for import.
    files: [],
    digest: hash('unreadable'),
  }));
  authenticate(ctx, 'checkout', prior, physical);
  return current;
}

async function write(dir: string, file: ArchiveFile) {
  const parts = file.name.split('/');
  const leaf = parts.pop();
  if (!leaf) unsafe();
  const folder = parts.reduce(child, dir);
  const path = join(folder, leaf);
  const out = await open(path, 'wx', file.mode & 0o111 ? 0o700 : 0o600);
  try {
    exact(folder);
    await out.writeFile(file.bytes);
  } finally {
    await out.close();
  }
}

export async function stage(ctx: Context, root: string, row: Row) {
  const parent = editRoot(ctx, root);
  const dir = mkdtempSync(join(parent, '.pending-'));
  const key = directoryKey(dir);
  const files: ArchiveFile[] = [];
  const check = () => {
    if (directoryKey(dir) !== key || editRoot(ctx, root) !== parent) unsafe();
  };
  async function add(file: ArchiveFile) {
    check();
    await write(dir, file);
    files.push(file);
  }
  async function cleanup() {
    check();
    const current = await tree(ctx, dir);
    check();
    if (current.digest === actual(files)) discard(dir, files);
  }
  try {
    await add({ name: 'SKILL.md', mode: 0o600, bytes: renderSkill(row, true) });
    if (row.trusted)
      for (const file of row.files) {
        const bytes = await readVerified(ctx.blobs, file);
        await add({ name: file.path, bytes, mode: file.executable ? 0o700 : 0o600 });
      }
    return { dir, check, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

function matchesLeaf(path: string, expected: Buffer) {
  exact(dirname(path));
  const named = lstatSync(path, { bigint: true });
  if (!named.isFile() || named.nlink !== 1n || named.size !== BigInt(expected.length)) return false;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (
      !opened.isFile() ||
      opened.nlink !== 1n ||
      opened.dev !== named.dev ||
      opened.ino !== named.ino ||
      opened.birthtimeNs !== named.birthtimeNs ||
      opened.size !== named.size
    )
      return false;
    const bytes = Buffer.alloc(expected.length);
    return readSync(fd, bytes) === bytes.length && bytes.equals(expected);
  } finally {
    closeSync(fd);
  }
}

// Windows can delay timestamp updates until a writer closes. Check the entire bounded archive
// after the last ownership callback, before removing even the first leaf.
export function matchesContents(dir: string, files: readonly ArchiveFile[]) {
  return files.every((file) => matchesLeaf(join(dir, file.name), file.bytes));
}

// Remove only the verified leaves. An unexpected directory or a late arrival stays intact.
export function discard(dir: string, files: ArchiveFile[]) {
  exact(dir);
  const parents = new Set<string>();
  for (const file of files) {
    const path = join(dir, file.name);
    exact(dirname(path));
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== file.bytes.length) unsafe();
    unlinkSync(path);
    for (let parent = dirname(path); parent !== dir; parent = dirname(parent)) parents.add(parent);
  }
  for (const parent of [...parents].sort((a, b) => b.length - a.length)) rmdirSync(parent);
  rmdirSync(dir);
}

export async function publish(
  ctx: Context,
  prepared: Awaited<ReturnType<typeof stage>>,
  item: Checkout,
) {
  prepared.check();
  const staged = await tree(ctx, prepared.dir);
  prepared.check();
  if (staged.digest !== item.treeHash) unsafe();
  owned(ctx, item.root, item.dir);
  item.proof = seal(ctx, 'checkout', item, prepared.dir);
  if (lstatSync(item.dir, { throwIfNoEntry: false })) throw new KodaError('db.conflict');
  renameSync(prepared.dir, item.dir);
}
