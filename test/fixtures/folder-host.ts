import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { chmod } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { tarGz, type Entry } from '../../scripts/host-bundle/archive';
import { KodaError } from '../../src/core/kernel';
import type { HostBuilds, InstallHost } from '../../src/core/hosts/install/ports';

/** A POSIX host that is a folder of this computer: its scripts run in a real shell. */
export interface FolderHostOptions {
  home: string;
  namespace: string;
  /** Folders of programs. Leaving one out takes `curl` or `tar` away from the host. */
  path?: string;
  shell?: readonly string[];
  /** Called before each script. `lost` ends the connection instead of running it. */
  before?(script: string): 'lost' | undefined;
  /** Called with the answer. `lost` keeps it from the desktop. */
  after?(script: string): 'lost' | undefined;
}

export function folderHost(options: FolderHostOptions): InstallHost & { scripts: string[] } {
  const scripts: string[] = [];
  const [program = '/bin/sh', ...args] = options.shell ?? ['/bin/sh', '-s'];
  return {
    target: 'linux-x64',
    namespace: options.namespace,
    scripts,
    async script(text, { signal }) {
      if (options.before?.(text) === 'lost') throw new KodaError('host.offline');
      scripts.push(text);
      const child = spawn(program, args, {
        env: { HOME: options.home, PATH: options.path ?? '/usr/local/bin:/usr/bin:/bin' },
        signal,
      });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
      child.stdin.on('error', () => undefined);
      child.stdin.end(text);
      const code = await new Promise<number | null>((resolve, reject) => {
        child.once('error', reject);
        child.once('close', resolve);
      });
      if (options.after?.(text) === 'lost') throw new KodaError('host.offline');
      return {
        code,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      };
    },
    async upload(path, body, { mode, signal }) {
      await pipeline(body, createWriteStream(path, { flags: 'wx', mode }), { signal });
      await chmod(path, mode);
    },
  };
}

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');

export const file = (path: string, text: string, executable = false): Entry => ({
  path,
  data: Buffer.from(text),
  executable,
});

/** A bundle in small: `node` is a script, and `koda-core serve` notes its arguments. */
export function smallBundle(entries: readonly Entry[] = []): Buffer {
  const own = [
    file('bin/node', '#!/bin/sh\nexit 0\n', true),
    file('bin/koda-core', '#!/bin/sh\nprintf "%s\\n" "$@" > "$HOME/started"\n', true),
    file('app/core-cli.js', 'export {};\n'),
  ];
  const paths = new Set(entries.map(({ path }) => path));
  return tarGz([...own.filter(({ path }) => !paths.has(path)), ...entries], 1_700_000_000);
}

export const URL_OF = 'https://releases.example.com/v1/koda-core-1.2.3-linux-x64.tar.gz';

/** The release on the desktop's side. `files` answers more names next to the bundle. */
export function fakeBuilds(
  bundle: Buffer,
  more: {
    helpers?: Partial<Record<'kodaHook' | 'kodaNetbridge', Buffer>>;
    files?: Record<string, Buffer | string>;
    releasePublicKey?: string;
    /** What the desktop gets for the bundle, when it is not the bundle. */
    served?: Buffer;
  } = {},
): HostBuilds & { downloads: string[] } {
  const downloads: string[] = [];
  const pin = (data: Buffer) => ({ size: data.length, sha256: sha256(data) });
  const { kodaHook = Buffer.from('#!/bin/sh\nexit 0\n'), kodaNetbridge } = more.helpers ?? {};
  return {
    downloads,
    manifest: {
      coreBundles: { 'linux-x64': { ...pin(bundle), url: URL_OF } },
      hostHelpers: Object.fromEntries(
        // One static program for both, as `openHostBuilds` says it.
        ['linux-x64', 'linux-musl-x64'].map((target) => [
          target,
          {
            kodaHook: pin(kodaHook),
            ...(kodaNetbridge ? { kodaNetbridge: pin(kodaNetbridge) } : {}),
          },
        ]),
      ),
    },
    ...(more.releasePublicKey === undefined ? {} : { releasePublicKey: more.releasePublicKey }),
    download(url) {
      downloads.push(url);
      const name = url.slice(url.lastIndexOf('/') + 1);
      const found = url === URL_OF ? (more.served ?? bundle) : more.files?.[name];
      return found === undefined
        ? Promise.reject(new KodaError('net.unreachable'))
        : Promise.resolve(Readable.from([Buffer.from(found)]));
    },
    helper: (_, name) =>
      Promise.resolve(
        Readable.from([name === 'kodaHook' ? kodaHook : (kodaNetbridge ?? Buffer.alloc(0))]),
      ),
  };
}
