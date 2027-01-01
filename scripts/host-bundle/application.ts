/** The part of a bundle that Koda wrote: the headless Core, its resources, its packages, its start. */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { TEST_BUILD_MARKER } from '../release-bundle.ts';
import type { Entry } from './archive.ts';
import { hostNotices, NOTICES } from '../package/notices/index.ts';
import { wrongBinary } from './check.ts';
import { filesOf, isProgram } from './files.ts';
import { root } from './pins.ts';
import { PORTABLE_CHECK } from './portable.ts';
import type { Target } from './targets.ts';
import { layOut, locate, trace } from './trace.ts';

export function launcher(commit: string, target: Target): Entry {
  const script = [
    '#!/bin/sh',
    '# Starts the Core of this folder with the Node of this folder (L24b §5.13).',
    'here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P) || exit 1',
    `KODA_BUILD_ID=${commit}`,
    'export KODA_BUILD_ID',
    ...(target === 'portable' ? PORTABLE_CHECK : ['node=$here/node']),
    'exec "$node" "$here/../app/core-cli.js" "$@"',
    '',
  ].join('\n');
  return { path: 'bin/koda-core', data: Buffer.from(script), executable: true };
}

/** `packages` is the folder whose `node_modules` fits the target. */
export function application(packages: string, target: Target, version: string): Entry[] {
  const main = join(root, 'out/main');
  if (!existsSync(main) || existsSync(join(main, TEST_BUILD_MARKER)))
    throw new Error('out/main is not a release build. Run `pnpm build`.');
  const plain = (path: string, from: string): Entry => ({
    path: 'app/' + path,
    data: readFileSync(from),
    executable: false,
  });
  const traced = trace(main, (name) => locate(name, packages) !== undefined);
  const about = { name: 'koda-core', version, type: 'module', private: true };
  const resources = readdirSync(join(root, 'resources'), { recursive: true, encoding: 'utf8' })
    .map((path) => path.replaceAll('\\', '/'))
    .filter((path) => /\.(?:json|gz|md)$/.test(path));
  const placed = layOut(packages, traced.packages, target);
  const notices = hostNotices(
    root,
    placed.map(({ from }) => from),
    target === 'portable',
  );
  return [
    { path: NOTICES, data: Buffer.from(notices), executable: false },
    {
      path: 'app/package.json',
      data: Buffer.from(JSON.stringify(about) + '\n'),
      executable: false,
    },
    ...traced.files.map((file) => plain(file, join(main, file))),
    ...resources.map((path) => plain('resources/' + path, join(root, 'resources', path))),
    ...placed
      .flatMap(({ at, from }) => {
        const name = at.split('node_modules/').at(-1) ?? '';
        return filesOf(from, name, target).map((path) => ({
          path: `app/${at}/${path}`,
          data: readFileSync(join(from, path)),
          executable: isProgram(path),
        }));
      })
      // Some packages bring the programs of every system under names that do not say so.
      .filter(({ data }) => wrongBinary(data, target) === undefined),
  ];
}
