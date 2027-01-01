import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { zip, type Entry } from '../../../../../scripts/host-bundle/archive';
import { KodaError } from '../../../kernel';
import type { HostBuilds } from '../ports';

/**
 * The bundle of a Windows host in small, for a host that is this computer (`hosts/windows/testing`).
 * Its Node is a script of a shell that does what the installer sees of a Core: it says its port,
 * ends when it is asked to, and can end at once with a code.
 */

const NODE = (work: string) => `#!/bin/sh
[ "$1" != -e ] || exit 0
run=$(printf '%s' "$4" | sed 's/^Z://; s/\\\\/\\//g')/../run
printf '%s\\n' "$@" > "$run/../../../../started"
${work}
`;
/**
 * Like a Core: `core.port` names the port and this process, and a time that it does not know. It ends
 * with the folder of its test too.
 */
export const SERVES = `printf '4567 %s 0\\n' $$ > "$run/core.port"
while [ -d "$run" ] && [ ! -e "$run/core.stop" ]; do sleep 0.1; done
rm -f "$run/core.port"
exit 0`;

export const entry = (path: string, text: string, executable = false): Entry => ({
  path,
  data: Buffer.from(text),
  executable,
});

export function smallWindowsBundle(work = SERVES, more: readonly Entry[] = []): Buffer {
  const own = [
    entry('bin/node.exe', NODE(work), true),
    entry('app/core-cli.js', 'export {};\n'),
    entry('app/node_modules/a b/ünï.js', 'export {};\n'),
  ];
  const paths = new Set(more.map(({ path }) => path));
  return zip([...own.filter(({ path }) => !paths.has(path)), ...more], 1_700_000_000);
}

export const pinOf = (data: Buffer) => ({
  size: data.length,
  sha256: createHash('sha256').update(data).digest('hex'),
});

/** The release on the side of the desktop. `served` is what it gets for the bundle. */
export function windowsBuilds(
  bundle: Buffer,
  more: { url?: string; served?: Buffer } = {},
): HostBuilds & { downloads: string[] } {
  const downloads: string[] = [];
  // Nobody listens there, so a host that tries it goes on at once.
  const url = more.url ?? 'https://127.0.0.1:9/koda-core-1.2.3-win32-x64.zip';
  return {
    downloads,
    manifest: { coreBundles: { 'win32-x64': { ...pinOf(bundle), url } }, hostHelpers: {} },
    download(from) {
      downloads.push(from);
      return Promise.resolve(Readable.from([more.served ?? bundle]));
    },
    helper: () => Promise.reject(new KodaError('core.internal')),
  };
}

/** What the Core of the last start was given. */
export const startedWith = (home: string): string[] | undefined =>
  existsSync(join(home, 'started'))
    ? readFileSync(join(home, 'started'), 'utf8').trimEnd().split('\n')
    : undefined;
