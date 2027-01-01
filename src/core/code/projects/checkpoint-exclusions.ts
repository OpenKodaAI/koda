import * as z from 'zod';
import { KodaError } from '../../kernel';
import type { WorkingCopy } from '../ports';
import type { ProjectsDeps } from './ports';
import { commands, hash, obstacles, paths } from './shared';

const marker = 'Koda-Exclusions-v1';
const fingerprint = z.string().regex(/^[0-9a-f]{64}$/);

export function checkpointMessage(label: 'run-start' | 'run-end', excluded: readonly string[]) {
  if (label === 'run-end' || !excluded.length) return Buffer.from(label + '\n');
  const ids = [...new Set(excluded.map(hash))].sort();
  return Buffer.from([label, '', marker, ...ids, ''].join('\n'));
}

function protectedPath(ids: Set<string>, path: string) {
  if (ids.has(hash(path))) return true;
  for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) {
    if (ids.has(hash(path.slice(0, i + 1)))) return true;
  }
  return false;
}

function exclusionIds(record: string | undefined) {
  if (record === undefined) return new Set<string>();
  const [version, ...rows] = record.split('\n');
  if (version !== marker || !rows.length || !rows.every((id) => fingerprint.safeParse(id).success))
    throw new KodaError('rewind.no_checkpoint');
  return new Set(rows);
}

export async function checkpointStart(d: ProjectsDeps, w: WorkingCopy, ref: string) {
  const out = await commands(d, w.root)(['cat-file', 'commit', ref], { acceptExit: [0, 1, 128] });
  const [headers, label, record, ...extra] = out.text.split('\n\n');
  const tree = /^tree ([a-f0-9]+)\n/.exec(headers ?? '')?.[1];
  if (out.exitCode || !tree || label !== 'run-start' || extra.length)
    throw new KodaError('rewind.no_checkpoint');
  const ids = exclusionIds(record);
  return {
    tree: d.git.oid(tree, w.format),
    excluded: (path: string) => ids.size > 0 && protectedPath(ids, path),
  };
}

/** Candidates that the current ignore rules do not cover. */
export async function eligiblePaths(
  d: ProjectsDeps,
  w: WorkingCopy,
  candidates: string[],
  obstacle = obstacles(d, w.root),
) {
  const queries: string[] = [];
  // Git refuses to look behind a link. No file is there to be ignored.
  for (const path of candidates) if ((await obstacle(path))?.kind !== 'symlink') queries.push(path);
  if (!queries.length) return candidates;
  // A private index loaded from the final tree would treat every new path as tracked.
  const current = await commands(d, w.root)(['check-ignore', '--stdin', '-z'], {
    ...paths(queries),
    acceptExit: [0, 1],
  });
  const ignored = new Set(current.data.split('\0'));
  return candidates.filter((path) => !ignored.has(path));
}
