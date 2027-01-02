import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, onTestFinished } from 'vitest';
import type { FakeSshOptions } from '../../../../test/fake-ssh';
import type { Link } from '../../../../test/fake-ssh/link';
import { file, smallBundle } from '../../../../test/fixtures/folder-host';
import { assertLedger } from '../../../../test/invariants';
import { standIn } from '../../../../test/fixtures/processes';
import { shortFolder } from '../../../../test/fixtures/short-folder';
import { listenForDesktop, type LinkListener } from '../../host-side/link';
import { createProcInfo } from '../../processes';
import { coreLinksOf } from '../compose';
import { createInProcessClient, fakeGitConfig, fakeOsUser, openTestCore } from '../testing';
import { desktopFixture, type DesktopOptions } from './m4-fixture';
import { hostsOf } from './m10-hosts-fixture';
import type { CoreOverrides, CorePorts } from './types';

/**
 * Two real Cores in one process (R4471): the desktop, and the one of an SSH host behind a real SSH
 * server and its own socket. Each has its database, its home folder and its clock.
 */

/** The version of the desktop, and of the bundle that it brings. */
const VERSION = '9.9.9-test';
const TARGET = `${process.platform === 'darwin' ? 'darwin' : 'linux'}-${process.arch}`;
const root = resolve(import.meta.dirname, '../../../..');

/**
 * What the bundle has at \`bin/koda-core\`. The Core of the test runs in this process, so the
 * program asks the test for it, and answers as \`--detach\` does: when the Core listens.
 */
const PROGRAM = `#!/bin/sh
for last in "$@"; do case $before in --socket) socket=$last ;; esac; before=$last; done
version=\${0%/bin/koda-core}
version=\${version##*/}
printf '%s\\n' "$version" >> "$HOME/versions"
printf '%s\\n' "$*" >> "$HOME/started"
printf '%s\\n' "$PATH" >> "$HOME/searched"
[ ! -e "$HOME/broken" ] || exit 70
[ ! -e "$HOME/broken-$version" ] || exit "$(cat "$HOME/broken-$version")"
printf '%s\\n' "$version $*" >> "$HOME/waiting"
# As the Core does: a port also without \`--loopback\`, when the name of the socket is too long.
listens() { [ -S "$socket" ] || [ -s "\${socket%sock}port" ]; }
until listens || [ -e "$HOME/over" ]; do sleep 0.05; done
`;

/** The release, as far as the host gets there: `no-release` in its home folder takes it away. */
const CURL = `#!/bin/sh
printf 'x\\n' >> "$HOME/downloads"
[ ! -e "$HOME/no-release" ] || exit 22
while [ -e "$HOME/slow-release" ]; do sleep 0.05; done
while [ $# -gt 0 ]; do
  case $1 in -o) shift; cp "\${0%/*}/release.tar.gz" "$1" ;; esac
  shift
done
`;

/** The resources of an app that has a bundle for the host, and the release where that one is. */
function resources(folder: string): { resourcesDir: string; bin: string; sha256: string } {
  const path = join(folder, 'resources');
  const bin = join(folder, 'bin');
  mkdirSync(path);
  mkdirSync(bin);
  const release = smallBundle([file('bin/koda-core', PROGRAM, true)]);
  writeFileSync(join(bin, 'release.tar.gz'), release);
  writeFileSync(join(bin, 'curl'), CURL, { mode: 0o755 });
  for (const name of readdirSync(join(root, 'resources')))
    if (name !== 'build-manifest.json')
      symlinkSync(join(root, 'resources', name), join(path, name));
  const url = 'https://releases.koda.invalid/koda-core.tar.gz';
  const sha256 = createHash('sha256').update(release).digest('hex');
  const coreBundles = { [TARGET]: { url, size: release.length, sha256 } };
  writeFileSync(join(path, 'build-manifest.json'), JSON.stringify({ coreBundles }));
  return { resourcesDir: path, bin, sha256 };
}

type HostCore = ReturnType<typeof openTestCore>;
export interface HostCoreOptions {
  ports?: Partial<CorePorts>;
  overrides?: CoreOverrides;
}
type Options = DesktopOptions & {
  /** The host's half, for the Core of one version. */
  host?: (home: string, version: string) => HostCoreOptions;
  /** The version that is there already. Null: Koda never was on this host. */
  installed?: string | null;
  /** What the SSH server of the host allows. */
  server?: Partial<FakeSshOptions>;
  /** Puts more into the resources of the app before it starts. */
  resources?: (folder: string) => void;
  /** Its home folder. The name of a socket has to fit in unless this is a long one. */
  homeName?: string;
  /** What its user has in the home folder. */
  before?: (home: string) => void;
  /** The agent programs that the desktop finds. Without it, Koda looks for none. */
  runtimeHost?: Parameters<typeof desktopFixture>[3];
};

export const twoCores =
  (start: Parameters<typeof desktopFixture>[0]) =>
  async ({ host: hostOptions, installed = VERSION, server, before, ...more }: Options = {}) => {
    const { runtimeHost, homeName = 'home', resources: extra, ...options } = more;
    const temp = shortFolder('koda-pair-');
    const home = join(temp, homeName);
    mkdirSync(home);
    before?.(home);
    onTestFinished(() => rmSync(temp, { recursive: true, force: true }));
    const { resourcesDir, bin, sha256 } = resources(temp);
    extra?.(resourcesDir);
    // On macOS the login shell puts the folders of the system before everything that it was given.
    appendFileSync(join(home, '.profile'), `PATH="${bin}:$PATH"\n`);
    const t = await desktopFixture(start, undefined, undefined, runtimeHost, () => ({
      ...{ resourcesDir, roots: [temp] },
      ...options,
    }))();
    const hosts = hostsOf(t);
    const env = { PATH: `${bin}:${process.env['PATH'] ?? '/usr/bin:/bin'}` };
    const fake = await hosts.server({ home, env, ...server });
    const id = await hosts.add('studio', fake);
    const { namespace } = t.db.prepare('select namespace from hosts where id = ?').get(id) as {
      namespace: string;
    };
    const space = join(home, '.koda/n', namespace);
    /** What an install leaves behind (L24b §5.13). */
    function put(version: string): void {
      const bundle = join(home, '.koda/core', version);
      for (const folder of [join(space, 'data'), join(space, 'run'), join(bundle, 'bin')])
        mkdirSync(folder, { recursive: true, mode: 0o700 });
      writeFileSync(join(bundle, 'bin/koda-core'), PROGRAM, { mode: 0o755 });
      writeFileSync(join(bundle, '.complete'), `${sha256}\n`);
      writeFileSync(join(space, 'core-version'), `${version}\n`);
      writeFileSync(join(space, 'data/link.key'), coreLinksOf(t.core).issueKey(id), {
        mode: 0o600,
      });
      t.db
        .prepare(`update hosts set core_state = 'installed', core_version = ? where id = ?`)
        .run(version, id);
    }
    if (installed !== null) put(installed);
    t.db.prepare(`update hosts set mode = 'remote-core', keep_connected = 1 where id = ?`).run(id);

    const socket = join(space, 'run/core.sock');
    /** Each copy of Koda has one of its own there. The newest comes last. */
    const running = new Map<
      string,
      { listener: LinkListener; alive: ReturnType<typeof standIn>; core: HostCore }
    >();
    let core: HostCore | undefined;
    let over = false;
    /** `start` has the version and the arguments of the program that waits for this Core. */
    async function run(at: string, start: string): Promise<void> {
      const [version = VERSION] = start.split(' ');
      const there = hostOptions?.(home, version) ?? {};
      const made = openTestCore(
        { hostNamespace: basename(at), appVersion: version },
        join(at, 'data'),
        {
          ...there.overrides,
          // Later than the last one: the ids of a test come from its clock.
          clockStart: (core ?? t).clock.now() + starts().length,
          ports: {
            osUser: fakeOsUser({ homeDir: home }),
            // The host is this computer, and a Mac has another sandbox than Linux.
            runtime: { platform: process.platform, node: process.versions.node },
            gitConfig: fakeGitConfig(),
            ...there.ports,
          },
        },
      );
      made.core.markReady();
      const { hostSide } = made.core;
      if (!hostSide) throw new Error('not the Core of a host');
      core = made;
      const listener = await listenForDesktop(
        {
          socket: join(at, 'run/core.sock'),
          loopback: start.includes('--loopback'),
          detach: false,
        },
        { accept: (ws) => hostSide.accept(ws), logger: made.logger },
      );
      // The process of that file is the one of the test, which nobody should end by its number.
      const alive = standIn(join(temp, `alive-${String(starts().length)}`));
      const began = createProcInfo().startTime(alive.pid) ?? 0;
      writeFileSync(join(at, 'run/core.pid'), `${String(alive.pid)} ${String(began)}\n`);
      running.set(at, { listener, alive, core: made });
    }
    /** Only whole ones: who writes a file makes it first, and it is empty then. */
    const lines = (name: string) =>
      existsSync(join(home, name))
        ? readFileSync(join(home, name), 'utf8').split('\n').slice(0, -1)
        : [];
    const starts = () => lines('started');
    const versions = () => lines('versions');
    /** The folder of the copy of Koda that a program was started for. */
    const spaceOf = (line: string) => /--data-dir (\S+)\/data/.exec(line)?.[1] ?? space;
    const end = (how: 'close' | 'crash', at = [...running.keys()].at(-1)) => {
      const one = running.get(at ?? '');
      if (!one || at === undefined) return;
      running.delete(at);
      one.listener.close();
      one.core[how]();
      one.alive.over();
    };
    // The program above waits for the Core of the test.
    const watching = (async () => {
      let known = 0;
      while (!over) {
        for (const [at, { alive }] of running) if (alive.asked()) end('close', at);
        // One that failed waits for nothing, however late it is seen here.
        const waiting = lines('waiting');
        const start = waiting.at(-1);
        if (start !== undefined && waiting.length > known) {
          // What stops a Core finds no process of its own here.
          const at = spaceOf(start);
          end('close', at);
          await run(at, start);
        }
        known = waiting.length;
        await sleep(20);
      }
    })();
    onTestFinished(async () => {
      over = true;
      appendFileSync(join(home, 'over'), '');
      await watching;
      // The Core of the host has a ledger of its own (L28 §5.7, I1). A test with a browser has
      // asked for it and ended that Core already (`browserWorld`).
      const ledgers = await Promise.allSettled(
        [...running.values()]
          .map(({ core: { core: one } }) => one)
          .filter((one) => one.db.conn.open)
          .map((one) => assertLedger(createInProcessClient(one), one.db.conn)),
      );
      for (const at of running.keys()) end('close', at);
      for (const ledger of ledgers) if (ledger.status === 'rejected') throw ledger.reason;
    });

    const link = () => coreLinksOf(t.core).status(id);
    /** The clock of the desktop goes on while the test waits, in small steps. */
    const reaches = (wanted: string, step = 0) =>
      expect
        .poll(
          () => {
            t.clock.advance(step);
            return link().state;
          },
          { timeout: process.env['CI'] ? 20_000 : 4_000, interval: 25 },
        )
        .toBe(wanted);
    return {
      cores: () => coreLinksOf(t.core),
      ...{ t, hosts, id, namespace, home, space, socket, link, reaches, starts, versions, lines },
      server: fake as typeof fake & { link: Link },
      /** The newest Core of the host. */
      get host() {
        if (!core) throw new Error('the Core of the host was never started');
        return core;
      },
      /** The Core dies. The files that it would have removed are removed for it. */
      kill: () => end('crash'),
      /** Starting it fails from now on, or works again. With a version, only of that one. */
      broken(on: boolean, version?: string, code = 70) {
        const path = join(home, version ? `broken-${version}` : 'broken');
        if (on) writeFileSync(path, `${String(code)}\n`);
        else rmSync(path, { force: true });
      },
      /** What the desktop knows about the Core of the host. */
      core: () =>
        t.db
          .prepare(
            'select core_state as state, core_version as version, last_error as error from hosts where id = ?',
          )
          .get(id) as { state: string; version: string | null; error: string | null },
      trust: () => hosts.trust(id, fake),
    };
  };
export type TwoCores = Awaited<ReturnType<ReturnType<typeof twoCores>>>;
