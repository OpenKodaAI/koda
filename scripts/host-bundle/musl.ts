/**
 * A plain Alpine has no `libstdc++` and no `libgcc_s`, and Node for musl asks for them. The bundle
 * brings both beside Node, from the packages of Alpine (R5284). Node gets a run path that names that
 * folder and nothing else, so no program that the Core starts sees them.
 */
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readTarGz, type Entry } from './archive.ts';
import { sourceOf } from './cross.ts';
import { inBuildImage } from './image.ts';
import { pinsIn, sha256 } from './pins.ts';
import type { Arch } from '../package/binaries.ts';

const LIBRARIES = [
  { name: 'libgcc', file: 'libgcc_s.so.1', from: /^usr\/lib\/libgcc_s\.so\.1$/ },
  { name: 'libstdc++', file: 'libstdc++.so.6', from: /^usr\/lib\/libstdc\+\+\.so\.6\.[\d.]+$/ },
] as const;
const LICENCES = ['GPL-3.0.txt', 'GCC-RUNTIME-EXCEPTION.txt'] as const;

const plain = (path: string, data: Buffer): Entry => ({ path, data, executable: false });

export async function muslLibraries(arch: Arch): Promise<Entry[]> {
  const libraries: Entry[] = [];
  for (const { name, file, from } of LIBRARIES) {
    const found = readTarGz(await sourceOf(`${name}-${arch}`)).find(
      ({ path, kind }) => kind === 'file' && from.test(path),
    );
    if (!found) throw new Error(file + ' is missing in the package of Alpine');
    libraries.push(plain('lib/' + file, found.data));
  }
  return [
    ...libraries,
    ...LICENCES.map((name) =>
      plain('lib/' + name, readFileSync(join(import.meta.dirname, 'licences', name))),
    ),
    plain('lib/NOTICE.txt', Buffer.from(notice(arch))),
  ];
}

const notice = (arch: Arch) =>
  [
    'libgcc_s.so.1 and libstdc++.so.6 are part of GCC, Copyright (C) Free Software Foundation, Inc.',
    'They are under the GNU General Public License, version 3 (GPL-3.0.txt), with the GCC Runtime',
    'Library Exception, version 3.1 (GCC-RUNTIME-EXCEPTION.txt). They are unchanged and come from:',
    '',
    ...LIBRARIES.map(({ name }) => pinsIn('sources.json')[`${name}-${arch}`]?.url ?? ''),
    '',
    'Their source: https://git.alpinelinux.org/aports/tree/main/gcc?h=3.20-stable',
    '',
  ].join('\n');

/** Node with the run path. The same Node gives the same bytes. */
export function withRunPath(node: Buffer, work: string): Buffer {
  const made = join(work, 'node-' + sha256(node).slice(0, 16));
  try {
    return readFileSync(made);
  } catch {
    // The first build on this computer.
  }
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, 'node'), node, { mode: 0o755 });
  inBuildImage("patchelf --set-rpath '$ORIGIN/../lib' /work/node", [`${work}:/work`]);
  copyFileSync(join(work, 'node'), made);
  return readFileSync(made);
}
