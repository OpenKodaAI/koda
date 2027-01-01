/**
 * Builds the Core for a host (L29 §5.6, L24b §5.13): Node, the headless Core and its packages.
 *
 *   node --experimental-strip-types scripts/host-bundle/index.ts [<target> …]
 *   node --experimental-strip-types scripts/host-bundle/index.ts --check <archive> <target>
 *
 * It needs a release build (`pnpm build`). The targets are in `targets.ts`, and one Linux machine
 * with Docker builds all of them. macOS and Windows also need the helper of their system. The
 * result is `out/host/koda-core-<version>-<target>.<tar.gz|zip>` and `out/host/<target>.json` with
 * its size and hash, which a release puts into the build manifest. The first run downloads what
 * `node.json` and `sources.json` pin.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tarGz, zip, type Entry } from './archive.ts';
import { application, launcher } from './application.ts';
import { problems, read } from './check.ts';
import { crossCompile } from './cross.ts';
import { compile, MODULES } from './natives.ts';
import { nodeOf } from './node.ts';
import { packagesFor } from './packages.ts';
import { out, root, sha256 } from './pins.ts';
import { portableEntries } from './portable.ts';
import { isTarget, isWindows, systemOf, type Target } from './targets.ts';

const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

/** The modules that somebody else's binary does not fit. macOS and Windows take the published ones. */
async function nativesOf(target: Target, packages: string, headers: string): Promise<Entry[]> {
  if (target === 'linux-x64') return compile(root, headers, join(out, 'natives', target));
  return systemOf(target)?.platform === 'linux'
    ? crossCompile(packages, headers, join(out, 'natives', target), target)
    : [];
}

async function build(target: Target) {
  const about = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
  const commit = git('rev-parse', '--short=12', 'HEAD');
  const seconds = Number(git('log', '-1', '--format=%ct'));
  const packages = packagesFor(target);
  const node = target === 'portable' ? undefined : await nodeOf(target);
  const natives = node ? await nativesOf(target, packages, node.headers) : [];
  const own = [
    ...(node?.entries ?? portableEntries()),
    ...(isWindows(target) ? [] : [launcher(commit, target)]),
    ...natives,
  ];
  // `build/` is what this computer compiled for itself, and `prebuilds/` gives way to our own files.
  const unused = natives.length > 0 || !node ? ['build', 'prebuilds'] : ['build'];
  const replaced = MODULES.flatMap(({ name }) =>
    unused.map((folder) => `app/node_modules/${name}/${folder}/`),
  );
  const paths = new Set(own.map(({ path }) => path));
  const all = [
    ...own,
    ...application(packages, target, about.version).filter(
      ({ path }) => !paths.has(path) && !replaced.some((folder) => path.startsWith(folder)),
    ),
  ];
  const archive = isWindows(target) ? zip(all, seconds) : tarGz(all, seconds);
  verify(archive, target);
  const name = `koda-core-${about.version}-${target}${isWindows(target) ? '.zip' : '.tar.gz'}`;
  writeFileSync(join(out, name), archive);
  const pin = { file: name, size: archive.length, sha256: sha256(archive), files: all.length };
  writeFileSync(join(out, target + '.json'), JSON.stringify(pin, null, 2) + '\n');
  process.stdout.write(`${name} ${pin.size} ${pin.sha256} ${pin.files} files\n`);
}

function verify(archive: Buffer, target: Target) {
  const found = problems(read(archive, target), target, root);
  if (found.length === 0) return;
  throw new Error(`This is not a bundle for ${target}:\n${found.slice(0, 40).join('\n')}`);
}

const args = process.argv.slice(2);
if (args[0] === '--check') {
  const [, file, target] = args;
  if (!file || !isTarget(target)) throw new Error('--check needs an archive and its target');
  verify(readFileSync(file), target);
} else {
  const targets = args.length > 0 ? args : ['linux-x64'];
  for (const target of targets) {
    if (!isTarget(target)) throw new Error('unknown target ' + target);
    await build(target);
  }
}
