import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { PackagePartSchema } from '../../../src/contracts/build-manifest';
import { feedName } from '../../../src/main/updates/names';
import { isWindows, TARGETS } from '../../../scripts/host-bundle/targets';
import { tarGz } from '../../../scripts/host-bundle/archive';
import { folderOf, packedApp } from '../../../scripts/package/layout';
import { buildManifest } from '../../../scripts/package/manifest';
import { partsOf } from '../../../scripts/package/parts';
import { installers, systemOf, type PackageTarget } from '../../../scripts/release/names';
import { trackOf } from '../../../scripts/package/track';
import { feedText } from '../updater/feeds';
import { bundle, NODE, pin, runtimes, sha256, VENDOR_FILES } from './carried';

/** What the build of a release leaves on the disk, without a compiler and without electron-builder. */

const real = join(import.meta.dirname, '../../..');
type Env = Readonly<Record<string, string>>;

function put(root: string, path: string, data: string | Buffer) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), data);
}

export const PAGE = 'https://github.com/an-owner/a-project';

/** A repository with what a release reads, and the tags of this version and of the one before. */
export function repository(root: string, version: string, publicKey: string, subjects: string[]) {
  mkdirSync(root, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  put(root, 'package.json', JSON.stringify({ version, repository: { url: `git+${PAGE}.git` } }));
  put(root, 'README.md', `# A project\n\nThe public key of a release: \`${publicKey}\`\n`);
  put(root, 'src/core/db/migrations/20260101000000_first.ts', '');
  put(root, 'resources/managed-runtimes.json', JSON.stringify(runtimes()));
  const kept = JSON.parse(
    readFileSync(join(real, 'scripts/host-bundle/node.json'), 'utf8'),
  ) as Record<string, { url?: string }>;
  const nodes = TARGETS.filter((target) => target !== 'portable').map((target) => {
    const url = kept[target]?.url ?? '';
    const data = 'archive ' + (url.split('/').at(-1) ?? '');
    return [target, { url, size: data.length, sha256: sha256(data) }] as const;
  });
  const pins = { version: NODE, ...Object.fromEntries(nodes) };
  put(root, 'scripts/host-bundle/node.json', JSON.stringify(pins));
  put(root, 'keys/test.asc', readFileSync(join(VENDOR_FILES, 'node-test-key.asc')));
  // The object format of this project, which not every program can read.
  git('init', '--object-format=sha256');
  const who = ['user.name=Test', 'user.email=test@example.com', 'commit.gpgsign=false'];
  const commit = (subject: string) =>
    git(...who.flatMap((one) => ['-c', one]), 'commit', '--allow-empty', '-m', subject);
  git('add', '.');
  commit('core/db: this was in the first version');
  git('tag', 'v0.9.0');
  for (const subject of subjects) commit(subject);
  git('tag', `v${version}`);
}

/** `pnpm helpers`: one file for each program, which says who signed it. */
export function helpers(root: string, targets: readonly string[], env: Env) {
  for (const part of PackagePartSchema.options) {
    const target = /^host-helpers\/([^/]+)\//.exec(part)?.[1];
    if (!target || !targets.includes(target)) continue;
    const by = target.startsWith('darwin') ? (env['KODA_SIGN_IDENTITY'] ?? 'ad hoc') : 'nobody';
    put(root, 'out/' + part.replace(/^host-/, ''), `${part} signed by ${by}`);
  }
  for (const target of targets)
    if (target.startsWith('darwin'))
      for (const addon of ['koda-keychain', 'koda-guide'])
        put(root, `out/helpers/${target}/${addon}.node`, 'addon');
}
/** `windows-helpers.ps1`. */
export function signWindowsHelpers(root: string) {
  for (const file of globSync('out/helpers/win32-*/*.exe', { cwd: root }))
    appendFileSync(join(root, file), ' and Azure');
}

/** `pnpm bundle:host`. */
export function hostBundles(root: string, targets: readonly string[], version: string) {
  for (const target of TARGETS) {
    if (!targets.includes(target)) continue;
    const file = `koda-core-${version}-${target}${isWindows(target) ? '.zip' : '.tar.gz'}`;
    const data = bundle(target);
    put(root, `out/host/${file}`, data);
    put(root, `out/host/${target}.json`, JSON.stringify({ file, ...pin(data) }));
  }
}

/** `pnpm build:relay --out out/relay`. */
export function relay(root: string, version: string) {
  const entries = ['Dockerfile', 'koda-relay.mjs'].map((path) => ({
    ...{ path: `package/${path}`, data: Buffer.from(`content of ${path}`), executable: false },
  }));
  put(root, `out/relay/koda-relay-${version}.tgz`, tarGz(entries, 0, 1));
}

/** `pnpm package`: the installers, the feed of this one processor, and the app with its manifest. */
export function packaged(root: string, target: PackageTarget, version: string, env: Env) {
  const system = systemOf(target);
  // What the real command makes before it packs.
  for (const part of PackagePartSchema.options)
    if (!/^(?:host-helpers|addons)\//.test(part)) put(root, `out/${part}`, part);
  const parts = partsOf(system, join(root, 'out'));
  const absent = parts.filter(({ from }) => !existsSync(from)).map(({ part }) => part);
  if (absent.length > 0) throw new Error(`Not built: ${absent.join(', ')}`);
  const manifest = buildManifest({ root, target: system, version, parts, missing: [], env });
  const folder = join(root, 'release', folderOf(system.platform, system.arch));
  const inside = join(packedApp(folder, system.platform).resources, 'resources');
  mkdirSync(inside, { recursive: true });
  writeFileSync(join(inside, 'build-manifest.json'), JSON.stringify(manifest));
  const names = installers(target, version, trackOf(system.platform, env) === 'unsigned');
  const files = Object.fromEntries(names.map((name) => [name, Buffer.from(`${name} as built`)]));
  for (const [name, data] of Object.entries(files)) {
    put(root, `release/${name}`, data);
    if (!/\.(?:deb|AppImage)$/.test(name)) put(root, `release/${name}.blockmap`, 'blocks');
  }
  put(root, `release/${feedName(system)}`, feedText(version, files));
}

/** The runner starts these with a shell, so the test does too. */
export const inShell = (root: string, line: string) =>
  execFileSync('/bin/sh', ['-c', line], { cwd: root, stdio: 'ignore' });
