import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { hostServer, npmCli, uvProgram } from './m10-host-mcp';
import { runtimeArchive, runtimePin } from './runtime-archive';

/** The vendors of Node and uv for the hosts of a test (L24b §5.34). Nothing reaches a network. */

const NODE = '26.15.0';
const UV = '0.13.16';

const linesOf = (file: string) =>
  existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];

/** A folder with the two archives and what their programs note. `pins` is for `managed-runtimes`. */
export function runtimeVendor() {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'koda-vendor-')));
  hostServer(folder, join(folder, 'mcp-log'));
  const pack = (kind: 'node' | 'uv', version: string) => {
    const node = `#!/bin/sh
[ "$1" = --version ] && { echo v${version}; exit 0; }
BY="$0" exec "${process.execPath}" "$@"
`;
    const files: Record<string, string> =
      kind === 'node'
        ? { 'bin/node': node, 'lib/node_modules/npm/bin/npm-cli.js': npmCli(folder) }
        : { uv: uvProgram(folder, version) };
    const archive = runtimeArchive({ kind, version, files });
    writeFileSync(join(folder, `${kind}-${version}`), archive);
    const { size: bytes, sha256, url } = runtimePin({ kind, version }, archive);
    return { kind, version, bytes, sha256, url };
  };
  const everywhere = (pin: ReturnType<typeof pack>) =>
    ['linux', 'linux-musl', 'darwin'].flatMap((os) =>
      ['x64', 'arm64'].map((arch) => ({ ...pin, os, arch })),
    );
  const pins = [...everywhere(pack('node', NODE)), ...everywhere(pack('uv', UV))];
  return {
    folder,
    pins,
    /** What npm and uv of these archives were told. */
    installs: () => linesOf(join(folder, 'install-log')),
    forget: () => rmSync(join(folder, 'install-log'), { force: true }),
  };
}

/** What a host finds before its own programs: a `curl` that has the archives, and no sandbox. */
export function hostWithoutRuntimes(
  vendor: Pick<ReturnType<typeof runtimeVendor>, 'folder'>,
  { sandbox = false }: { sandbox?: boolean } = {},
) {
  const tools = realpathSync(mkdtempSync(join(tmpdir(), 'koda-tools-')));
  const program = (name: string, script: string) =>
    writeFileSync(join(tools, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  program(
    'curl',
    `echo "$*" >> "${tools}/curl-log"
to=$(echo "$*" | sed 's/.* -o \\([^ ]*\\) .*/\\1/')
case "$*" in
  *node-v${NODE}*) cp "${tools}/node-archive" "$to" ;;
  *uv-v${UV}*) cp "${tools}/uv-archive" "$to" ;;
  *) exit 22 ;;
esac`,
  );
  if (!sandbox) for (const name of ['bwrap', 'sandbox-exec']) program(name, 'exit 1');
  copyFileSync(join(vendor.folder, `node-${NODE}`), join(tools, 'node-archive'));
  copyFileSync(join(vendor.folder, `uv-${UV}`), join(tools, 'uv-archive'));
  const PATH = [tools, '/usr/bin', '/bin'].join(delimiter);
  return {
    PATH,
    /** This computer has a Node of its own, and the login shell of the host would find it. */
    login: (home: string) => writeFileSync(join(home, '.profile'), `PATH=${PATH}\n`),
    archive: (kind: 'node' | 'uv') => join(tools, `${kind}-archive`),
    fetched: () => linesOf(join(tools, 'curl-log')),
    close: () => rmSync(tools, { recursive: true, force: true }),
  };
}
