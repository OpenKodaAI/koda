import { KodaError } from '../../kernel';
import type { WorkingCopy } from '../ports';
import type { ProjectsDeps } from './ports';
import type { RestoreInput } from './checkpoints';
import { commands, located, parents, paths, hash } from './shared';
import { checkpointStart, eligiblePaths } from './checkpoint-exclusions';
import { absent, changes, insideSubmodule } from './checkpoint-delta';
import { observe } from './restore-state';

function requiresConfirmation(input: RestoreInput, count: number, digest: string) {
  if (input.expectedConflictDigest !== undefined && input.expectedConflictDigest !== digest)
    return true;
  return count > 0 && (!input.force || !input.expectedConflictDigest);
}

export async function restore(
  d: ProjectsDeps,
  w: WorkingCopy,
  ref: string,
  input: RestoreInput,
  index: string,
) {
  const run = commands(d, w.root, undefined, index);
  const { tree: from, excluded } = await checkpointStart(d, w, ref);
  const pair = d.db.conn
    .prepare(
      `select 1 from checkpoints c join checkpoints e on c.worktree_id=e.worktree_id
    where c.kind='git' and e.kind='git' and c.pruned_at is null and e.pruned_at is null
    and c.worktree_id=? and c.ref=? and c.tree_sha=? and e.end_tree_sha=? limit 1`,
    )
    .get(w.worktreeId, ref, from, input.endTreeSha);
  if (!pair) throw new KodaError('rewind.no_checkpoint');
  const delta = await changes(d, w, from, input.endTreeSha);
  const candidates = [...new Set(input.paths)]
    .filter((path) => {
      const change = delta.get(path);
      if (!change || (change.created && excluded(path))) return false;
      return located(d, w.root, path) !== null && !insideSubmodule(delta, path);
    })
    .sort();
  if (!candidates.length) return [];
  await run(['read-tree', input.endTreeSha]);
  async function review() {
    const { observations, conflicts, selected } = await observe(d, w, run, delta, candidates);
    const digest = hash([w.worktreeId, ref, from, input.endTreeSha, observations]);
    const preview = conflicts
      .slice(0, 20)
      .map((p) => p.replaceAll('\n', '\\n').replaceAll('\r', '\\r'));
    while (preview.join('\n').length > 4096) preview.pop();
    return {
      selected,
      params: { digest, count: conflicts.length, shown: preview.length, paths: preview.join('\n') },
    };
  }
  const { params } = await review();
  if (requiresConfirmation(input, params.count, params.digest))
    throw new KodaError('rewind.conflict', { params });
  const { params: fresh, selected } = await review();
  if (
    fresh.digest !== params.digest ||
    (await eligiblePaths(d, w, selected)).length !== selected.length
  )
    throw new KodaError('rewind.conflict', { params: fresh });
  if (!selected.length) return [];
  // Putting a file back removes the directory in its place. Git then no longer knows what was in it.
  const files = new Set(selected.filter((path) => delta.get(path)?.from !== absent));
  const targets = selected.filter((path) => !parents(path).some((parent) => files.has(parent)));
  await run(
    ['restore', '--worktree', '--source=' + from, '--pathspec-from-file=-', '--pathspec-file-nul'],
    paths(targets),
  );
  return selected;
}
