import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createIdGenerator, FakeClock, KodaError } from '../../kernel';
import { createHostInstaller, createHostRemoval } from './installer';
import type { InstallStep } from './ports';
import { fakeBuilds, folderHost, smallBundle } from '../../../../test/fixtures/folder-host';
import {
  runtimeArchive,
  runtimePin,
  type RuntimeArchive,
} from '../../../../test/fixtures/runtime-archive';

const NS = 'ABCDEFGHJKMNPQRSTVWXYZ2345';
const OTHER = 'ZZCDEFGHJKMNPQRSTVWXYZ2345';
const NODE: RuntimeArchive = { kind: 'node', version: '26.15.0' };
const UV: RuntimeArchive = { kind: 'uv', version: '0.13.16' };

const GLIBC =
  'node: error while loading shared libraries: libatomic.so.1: cannot open shared object file: No such file or directory';
const MUSL =
  'Error loading shared library libstdc++.so.6: No such file or directory (needed by node)';

/** The scripts of a POSIX host. Windows has no `/bin/sh` to run them with. */
const onPosix = describe.skipIf(process.platform === 'win32');

const signal = new AbortController().signal;
const ids = createIdGenerator(new FakeClock());
const installer = createHostInstaller({ builds: fakeBuilds(smallBundle()), ids });
let home: string;
let tools: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "koda host's ")));
  tools = realpathSync(mkdtempSync(join(tmpdir(), 'koda-tools-')));
  program('curl', 'exit 7');
});
afterEach(() => {
  chmodSync(home, 0o700);
  rmSync(home, { recursive: true, force: true });
  rmSync(tools, { recursive: true, force: true });
});
const program = (name: string, body: string) =>
  writeFileSync(join(tools, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
const at = (...path: string[]) => join(home, '.koda', ...path);
const names = () => readdirSync(at('runtime')).sort();
const host = (namespace = NS) =>
  folderHost({
    ...{ home, namespace },
    path: [tools, '/usr/local/bin', '/usr/bin', '/bin'].join(delimiter),
  });

/** Installs one, through this computer unless the host's `curl` is replaced. */
async function install(
  of: RuntimeArchive,
  {
    on = host(),
    served,
    steps,
  }: { on?: ReturnType<typeof host>; served?: Buffer; steps?: InstallStep[] } = {},
) {
  const archive = runtimeArchive(of);
  const asked: string[] = [];
  const done = await installer.ensureRuntime(
    on,
    runtimePin(of, archive),
    (_, url) => {
      asked.push(url);
      return Promise.resolve(Readable.from([served ?? archive]));
    },
    { signal, onStep: (step) => steps?.push(step) },
  );
  return { ...done, asked, archive };
}
const refused = (step: string, reason: string) => ({
  code: 'host.install_failed',
  messageRef: { params: { step, reason } },
});
const old = (name: string) =>
  utimesSync(at('runtime', name, '.complete'), 1_700_000_000, 1_700_000_000);

onPosix('a runtime for the MCP servers of a host (L24b §5.34)', () => {
  it('L24b AC 56: goes to its own folder in the home, closed to everyone else, without the links', async () => {
    const steps: InstallStep[] = [];
    const { program: node, reused, asked } = await install(NODE, { steps });
    expect(reused).toBe(false);
    expect(asked).toEqual(['https://runtimes.example.com/26.15.0/node-v26.15.0-linux-x64.tar.gz']);
    expect(node).toBe(at('runtime', 'node-26.15.0', 'bin/node'));
    expect([...new Set(steps)]).toEqual([
      ...['inspect', 'download', 'upload', 'verify', 'unpack', 'place'],
    ]);
    expect(names()).toEqual(['node-26.15.0']);
    for (const path of ['.', 'bin', 'bin/node'])
      expect(lstatSync(at('runtime', 'node-26.15.0', path)).mode & 0o777).toBe(0o700);
    expect(existsSync(at('runtime', 'node-26.15.0', 'bin/npm'))).toBe(false);
    expect(existsSync(at('runtime', 'node-26.15.0', 'lib/node_modules/npm/bin/npm-cli.js'))).toBe(
      true,
    );
    // Nothing outside the folder of Koda.
    expect(readdirSync(home)).toEqual(['.koda']);
  });

  it('has uv without a folder of programs', async () => {
    const { program: uv } = await install(UV);
    expect(uv).toBe(at('runtime', 'uv-0.13.16', 'uv'));
  });

  it('is fetched by the host itself, and from the mirror when the vendor does not answer', async () => {
    const archive = runtimeArchive(NODE);
    writeFileSync(join(tools, 'archive'), archive);
    program(
      'curl',
      [
        `echo "$*" >> "${tools}/calls"`,
        'case "$*" in *mirror.example.com*) ;; *) exit 22 ;; esac',
        `cp "${tools}/archive" "$(echo "$*" | sed 's/.*-o \\([^ ]*\\) .*/\\1/')"`,
      ].join('\n'),
    );
    const none = () => Promise.reject(new KodaError('net.unreachable'));
    await installer.ensureRuntime(host(), runtimePin(NODE, archive), none, { signal });
    expect(names()).toEqual(['node-26.15.0']);
    expect(readFileSync(join(tools, 'calls'), 'utf8').trim().split('\n')).toHaveLength(2);
  });

  it('L24b AC 56: with one other byte nothing is unpacked', async () => {
    const served = runtimeArchive(NODE);
    served.writeUInt8(served.readUInt8(40) ^ 1, 40);
    const on = host();
    await expect(install(NODE, { on, served })).rejects.toMatchObject(
      refused('download', 'mismatch'),
    );
    expect(on.scripts.join()).not.toContain('tar -xof');
    expect(names().filter((name) => !name.endsWith('.part'))).toEqual([]);
  });

  it.each([
    ['has two folders on top', { second: true }, 'incomplete'],
    ['has no npm', { without: ['lib/node_modules/npm/bin/npm-cli.js'] }, 'incomplete'],
    ['is another version', { says: 'v26.15.1' }, 'not_runnable'],
    ['needs a library that glibc does not find', { fails: GLIBC }, 'library'],
    ['needs a library that musl does not find', { fails: MUSL }, 'library'],
  ])('refuses an archive that %s, and leaves nothing of it', async (_, more, reason) => {
    await expect(install({ ...NODE, ...more })).rejects.toMatchObject(refused('unpack', reason));
    expect(names()).toEqual([]);
  });

  it('never goes through a link in the archive', async () => {
    const outside = join(home, 'work');
    mkdirSync(outside);
    writeFileSync(join(outside, 'notes.txt'), 'mine');
    await install({ ...NODE, links: { 'lib/work': outside } });
    // Some builds of tar leave a file with the name of the place instead of the link.
    const left = lstatSync(at('runtime', 'node-26.15.0', 'lib/work'), { throwIfNoEntry: false });
    expect(left?.isSymbolicLink() ?? false).toBe(false);
    expect(readdirSync(outside)).toEqual(['notes.txt']);
  });

  it('is there once for every desktop, and goes when the last one takes another', async () => {
    await install(NODE);
    await expect(install(NODE, { on: host(OTHER) })).resolves.toMatchObject({
      ...{ reused: true, asked: [] },
    });
    const node = (version: string) => [{ kind: 'node' as const, version }];
    await installer.claimRuntimes(host(), node('26.15.0'), signal);
    await installer.claimRuntimes(host(OTHER), node('26.15.0'), signal);
    await install({ ...NODE, version: '26.16.0' });
    old('node-26.15.0');
    await expect(installer.claimRuntimes(host(), node('26.16.0'), signal)).resolves.toEqual({
      removed: [],
    });
    // The other desktop leaves the host: nobody names the old version now.
    const { removeNamespace } = createHostRemoval({ ids });
    await expect(removeNamespace(host(OTHER), signal)).resolves.toEqual({ last: false });
    expect(names()).toEqual(['node-26.16.0']);
  });

  it('keeps for a day what another desktop has just placed, and what is not a runtime', async () => {
    await install(UV);
    mkdirSync(at('runtime', 'notes'));
    await expect(installer.claimRuntimes(host(OTHER), [], signal)).resolves.toEqual({
      removed: [],
    });
    old('uv-0.13.16');
    await expect(installer.claimRuntimes(host(OTHER), [], signal)).resolves.toEqual({
      removed: ['uv-0.13.16'],
    });
    expect(names()).toEqual(['notes']);
  });
});
