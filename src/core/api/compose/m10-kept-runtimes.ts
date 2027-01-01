import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { programOfRuntime } from '../../hosts';

/**
 * The Node and the uv that the desktop left on this host for MCP servers, after a yes of its person
 * (L24b §5.34). The Core of the host only uses them. The file of its namespace says which ones.
 */

// Windows has neither of the last two, and its files are looked at by their name first.
const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = constants;
const LIST_BYTES = 4_096;
const NAME = /^(node|uv)-(\d{1,5}\.\d{1,5}\.\d{1,5})$/;

function listed(space: string): string[] {
  let fd: number | undefined;
  const file = join(space, 'runtimes');
  try {
    if (!isFile(file)) return [];
    fd = openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    if (!fstatSync(fd).isFile()) return [];
    const text = Buffer.alloc(LIST_BYTES);
    return text.toString('utf8', 0, readSync(fd, text)).split('\n');
  } catch {
    return [];
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
/** A file, and not a link to one. */
const isFile = (path: string) => lstatSync(path, { throwIfNoEntry: false })?.isFile() === true;

/** `dataDir` is `~/.koda/n/<namespace>/data`. It asks each time: the desktop may bring one now. */
export function keptRuntimes(dataDir: string, platform: string = process.platform) {
  const space = dirname(dataDir);
  const root = join(dirname(dirname(space)), 'runtime');
  return (kind: 'node' | 'uv'): { command: string; version: string } | undefined => {
    for (const name of listed(space)) {
      const [, found, version] = NAME.exec(name) ?? [];
      if (found !== kind || version === undefined) continue;
      const command = join(root, name, programOfRuntime(kind, platform === 'win32'));
      if (isFile(join(root, name, '.complete')) && isFile(command)) return { command, version };
    }
    return undefined;
  };
}
