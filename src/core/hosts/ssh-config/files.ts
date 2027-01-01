import { constants } from 'node:fs';
import { open, readdir } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { KodaError } from '../../kernel';
import { matchesPattern, parseLines, type ConfigLine } from './lines';

/** Reads the user's client files. They are read, never written, and only as regular files. */

export const CONFIG_LIMITS = { bytes: 1024 * 1024, files: 64, depth: 16, matches: 64 } as const;

/** A line, or the file that an `Include` brought in at that place. */
export type ConfigItem = ConfigLine | { key: 'include'; files: ConfigItem[][] };

const missing = new Set(['ENOENT', 'ENOTDIR']);
const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code ?? '';

/** The text of a regular file, undefined when there is none. A pipe or a device is refused. */
export async function readTextFile(path: string, limit: number): Promise<string | undefined> {
  let file;
  try {
    // A named pipe would hold an ordinary open until somebody writes into it.
    file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    if (missing.has(codeOf(error))) return undefined;
    throw error;
  }
  try {
    const found = await file.stat();
    if (!found.isFile() || found.size > limit) throw new Error('not a file to read');
    const buffer = Buffer.alloc(limit + 1);
    const { bytesRead } = await file.read(buffer, 0, limit + 1, 0);
    if (bytesRead > limit) throw new Error('not a file to read');
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally {
    await file.close();
  }
}

/** The files of one `Include` argument. A wildcard stands in any part of the path. */
async function expand(pattern: string): Promise<string[]> {
  if (!/[*?]/.test(pattern)) return [pattern];
  const parent = dirname(pattern);
  const name = basename(pattern);
  const found: string[] = [];
  for (const folder of parent === pattern ? [parent] : await expand(parent)) {
    if (!/[*?]/.test(name)) {
      found.push(join(folder, name));
      continue;
    }
    const names = await readdir(folder).catch(() => []);
    for (const entry of names.sort())
      if ((!entry.startsWith('.') || name.startsWith('.')) && matchesPattern(entry, name))
        found.push(join(folder, entry));
    if (found.length > CONFIG_LIMITS.matches) break;
  }
  return found.slice(0, CONFIG_LIMITS.matches);
}

/**
 * The user's file with everything it includes. An empty list when the user has none.
 * `host.ssh_config_unreadable` when a file cannot be read or the limits are passed.
 */
export async function readConfig(home: string): Promise<ConfigItem[]> {
  const folder = join(home, '.ssh');
  let files = 0;
  const unreadable = () => new KodaError('host.ssh_config_unreadable');

  async function load(path: string, depth: number): Promise<ConfigItem[]> {
    files += 1;
    if (files > CONFIG_LIMITS.files || depth > CONFIG_LIMITS.depth) throw unreadable();
    const text = await readTextFile(path, CONFIG_LIMITS.bytes).catch(() => {
      throw unreadable();
    });
    const items: ConfigItem[] = [];
    for (const line of parseLines(text ?? '')) {
      if (line.key !== 'include') {
        items.push(line);
        continue;
      }
      const inner: ConfigItem[][] = [];
      for (const arg of line.args) {
        const named = arg.startsWith('~/') ? join(home, arg.slice(2)) : arg;
        // A share of another computer would send this user's name there when it is opened.
        if (named.startsWith('\\\\') || named.startsWith('//')) throw unreadable();
        const full = isAbsolute(named) ? named : join(folder, named);
        for (const file of await expand(full)) inner.push(await load(file, depth + 1));
      }
      items.push({ key: 'include', files: inner });
    }
    return items;
  }
  return load(join(folder, 'config'), 0);
}
