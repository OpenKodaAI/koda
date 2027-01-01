import { KodaError } from '../../kernel';
import type { WorkingCopy } from '../ports';
import type { ProjectsDeps } from './ports';
import { commands, parents } from './shared';

export const absent = '000000';
const submodule = '160000';
export interface Change {
  /** Modes in the start and end trees; `absent` when the tree has nothing at the path. */
  from: string;
  mode: string;
  /** Blob in the end tree. */
  oid: string | null;
  created: boolean;
}

export async function changes(d: ProjectsDeps, w: WorkingCopy, from: string, to: string) {
  const run = commands(d, w.root);
  const out = await run(
    [
      'diff-tree',
      '--no-renames',
      '--raw',
      '--no-abbrev',
      '-r',
      '-z',
      d.git.oid(from, w.format),
      d.git.oid(to, w.format),
      '--',
    ],
    { maxBytes: 32 * 1024 * 1024 },
  );
  const records = out.data.split('\0');
  const result = new Map<string, Change>();
  for (let i = 0; i < records.length - 1; i += 2) {
    const m = /^:([0-7]{6}) ([0-7]{6}) [a-f0-9]+ ([a-f0-9]+) ([ADMT])$/.exec(records[i] ?? '');
    const path = records[i + 1];
    if (!m?.[1] || !m[2] || !m[3] || !path) throw new KodaError('rewind.no_checkpoint');
    result.set(path, {
      from: m[1],
      mode: m[2],
      oid: m[2] === absent ? null : d.git.oid(m[3], w.format),
      created: m[4] === 'A',
    });
  }
  return result;
}

/** A submodule is another repository's checkout. Rewind leaves it and what it holds alone. */
export function insideSubmodule(delta: ReadonlyMap<string, Change>, path: string) {
  return [...parents(path), path].some((name) => {
    const change = delta.get(name);
    return change?.from === submodule || change?.mode === submodule;
  });
}
