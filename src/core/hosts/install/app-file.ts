import { createHash } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * An app of macOS is a folder, and a helper of the manifest is a file with one size and one hash
 * (L29 §5.2). So the folder travels as one file: for each file of it, in the order of the bytes of
 * its path, the line `<755 or 644> <size> <path>` and then what it holds. The build, the installer
 * and the Core of a host use this file, and `packedApp` in `app-scripts.ts` is the same for `sh`.
 *
 * It imports nothing of Koda, because `scripts/helpers.mjs` loads it too.
 */

export interface AppFile {
  /** `Contents/MacOS/koda-desk` */
  path: string;
  runs: boolean;
  body: Buffer;
}

const FILES_MAX = 64;
const PATH_MAX = 200;
const HEAD_MAX = PATH_MAX + 24;
/** No name that a shell, a line or a path could read as something else. */
const PATH = /^[A-Za-z0-9_][A-Za-z0-9._ -]*(?:\/[A-Za-z0-9_][A-Za-z0-9._ -]*)*$/;
const HEAD = /^(755|644) (0|[1-9]\d{0,8}) (.+)$/;

const order = (a: AppFile, b: AppFile) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
const good = (path: string) => path.length <= PATH_MAX && PATH.test(path);

/** A file cannot be a folder of another one, and nothing comes twice. */
function apart(files: readonly AppFile[]): boolean {
  const all = new Set(files.map(({ path }) => path));
  const parents = files.flatMap(({ path }) => {
    const parts = path.split('/');
    return parts.slice(1).map((_, i) => parts.slice(0, i + 1).join('/'));
  });
  return all.size === files.length && !parents.some((one) => all.has(one));
}

/** Undefined for files that no app of Koda has. */
export function packApp(files: readonly AppFile[]): Buffer | undefined {
  if (files.length === 0 || files.length > FILES_MAX || !apart(files)) return undefined;
  if (!files.every(({ path }) => good(path))) return undefined;
  return Buffer.concat(
    [...files]
      .sort(order)
      .flatMap(({ path, runs, body }) => [
        Buffer.from(`${runs ? '755' : '644'} ${body.length} ${path}\n`),
        body,
      ]),
  );
}

/** Undefined for bytes that `packApp` never makes: another order, a strange name, one byte more. */
export function unpackApp(bytes: Buffer): AppFile[] | undefined {
  const files: AppFile[] = [];
  let at = 0;
  while (at < bytes.length) {
    const end = bytes.subarray(at, at + HEAD_MAX).indexOf(10);
    const head = end < 0 ? null : HEAD.exec(bytes.subarray(at, at + end).toString('latin1'));
    if (!head || files.length === FILES_MAX) return undefined;
    const [, mode, size, path = ''] = head;
    const from = at + end + 1;
    at = from + Number(size);
    const before = files.at(-1)?.path;
    if (at > bytes.length || !good(path) || (before !== undefined && before >= path))
      return undefined;
    files.push({ path, runs: mode === '755', body: bytes.subarray(from, at) });
  }
  return files.length > 0 && apart(files) ? files : undefined;
}

/**
 * The files of an app on this computer, for `packApp`. Undefined when there is a link or anything
 * else that is neither a file nor a folder: what it leads to could change after the look.
 */
export async function readApp(folder: string): Promise<AppFile[] | undefined> {
  const files: AppFile[] = [];
  async function look(inside: string): Promise<boolean> {
    const here = join(folder, inside);
    if (!(await lstat(here)).isDirectory()) return false;
    for (const name of await readdir(here)) {
      const path = inside === '' ? name : `${inside}/${name}`;
      const stat = await lstat(join(folder, path));
      if (stat.isDirectory()) {
        if (!(await look(path))) return false;
      } else if (stat.isFile() && files.length < FILES_MAX) {
        const body = await readFile(join(folder, path));
        files.push({ path, runs: (stat.mode & 0o100) !== 0, body });
      } else return false;
    }
    return true;
  }
  return (await look('').catch(() => false)) ? files : undefined;
}

/** The SHA-256 that the manifest has for the app in this folder. Undefined when it is none. */
export async function hashApp(folder: string): Promise<string | undefined> {
  const files = await readApp(folder);
  const packed = files && packApp(files);
  return packed && createHash('sha256').update(packed).digest('hex');
}
