import { constants } from 'node:fs';
import { lstat, open, realpath, readdir } from 'node:fs/promises';
import { join, relative, isAbsolute, sep, matchesGlob } from 'node:path';
import { isSensitiveFile } from '../guardrails';
import { KodaError } from '../kernel';

export type Allowed = (path: string) => boolean;
function under(root: string, path: string) {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}
export async function checkRoot(path: string, allowed: Allowed) {
  try {
    const stat = await lstat(path);
    if (
      stat.isDirectory() &&
      !stat.isSymbolicLink() &&
      (await realpath(path)) === path &&
      allowed(path)
    )
      return path;
  } catch {
    /* Removed or inaccessible. */
  }
  throw new KodaError('knowledge.location_missing');
}
async function checked(root: string, path: string, allowed: Allowed) {
  if (!allowed(path) || !under(root, path)) return;
  const stat = await lstat(path);
  if (stat.isSymbolicLink() || (await realpath(path)) !== path) return;
  return stat;
}
export async function readLocal(
  root: string,
  path: string,
  allowed: Allowed,
  cap: number,
  signal: AbortSignal,
) {
  const stat = await checked(root, path, allowed);
  if (!stat?.isFile() || stat.nlink !== 1 || stat.size > cap)
    throw new KodaError('knowledge.location_missing');
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const verify = async () => {
      const s = await fd.stat();
      if (
        !s.isFile() ||
        s.nlink !== 1 ||
        s.ino !== stat.ino ||
        s.dev !== stat.dev ||
        s.ctimeMs !== stat.ctimeMs ||
        s.size !== stat.size ||
        !(await checked(root, path, allowed))
      )
        throw new KodaError('knowledge.location_missing');
    };
    await verify();
    const bytes = Buffer.alloc(stat.size);
    for (let offset = 0; offset < stat.size;) {
      signal.throwIfAborted();
      const n = await fd.read(bytes, offset, stat.size - offset, offset);
      if (!n.bytesRead) throw new KodaError('knowledge.location_missing');
      offset += n.bytesRead;
    }
    await verify();
    return bytes;
  } finally {
    await fd.close();
  }
}
type Rule = (path: string, dir: boolean) => boolean | undefined;
function rule(base: string, raw: string): Rule[] {
  const pattern = raw.trim();
  if (!pattern || pattern.startsWith('#') || pattern.length > 512) return [];
  const negate = pattern.startsWith('!');
  const onlyDir = pattern.endsWith('/');
  const glob = pattern.replace(/^!?\\?\/?/, '').replace(/\/$/, '');
  if (!glob) return [];
  const anchored = pattern.startsWith('/') || glob.includes('/');
  return [
    (path, dir) => {
      if (onlyDir && !dir) return;
      const name = path.slice(base.length);
      if (matchesGlob(anchored ? name : name.split('/').at(-1)!, glob)) return !negate;
    },
  ];
}
function excluded(rules: Rule[], path: string, dir: boolean) {
  let ignored = false;
  for (const test of rules) ignored = test(path, dir) ?? ignored;
  return ignored;
}
export async function* walk(
  root: string,
  include: string[],
  allowed: Allowed,
  signal: AbortSignal,
) {
  await checkRoot(root, allowed);
  const dirs = [{ path: root, base: '', rules: [] as Rule[] }];
  while (dirs.length) {
    signal.throwIfAborted();
    const { path, base, rules } = dirs.pop()!;
    if (!(await checked(root, path, allowed))?.isDirectory()) continue;
    const entries = await readdir(path, { withFileTypes: true });
    const current = [...rules];
    for (const file of ['.gitignore', '.kodaignore']) {
      if (!entries.some((e) => e.name === file && e.isFile())) continue;
      const bytes = await readLocal(root, join(path, file), allowed, 256_000, signal);
      current.push(
        ...bytes
          .toString('utf8')
          .split(/\r?\n/)
          .flatMap((s) => rule(base, s)),
      );
    }
    for (const entry of entries) {
      signal.throwIfAborted();
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.isSymbolicLink())
        continue;
      const externalId = base + entry.name;
      if (externalId.length > 4096 || excluded(current, externalId, entry.isDirectory())) continue;
      const full = join(path, entry.name);
      if (!allowed(full)) continue;
      // No snippet and no embedding call holds a key. A person can still add such a file by itself.
      if (entry.isFile() && isSensitiveFile(entry.name)) continue;
      if (entry.isDirectory()) {
        dirs.push({ path: full, base: externalId + '/', rules: current });
        continue;
      }
      if (!entry.isFile() || (include.length && !include.some((g) => matchesGlob(externalId, g))))
        continue;
      const s = await checked(root, full, allowed);
      if (!s?.isFile() || s.nlink !== 1) continue;
      yield {
        externalId,
        title: entry.name,
        path: full,
        size: s.size,
        mtime: Math.trunc(s.mtimeMs),
        read: () => readLocal(root, full, allowed, 20_000_000, signal),
      };
    }
  }
}
