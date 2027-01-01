import {
  GitCommitSchema,
  SourceControlStateSchema,
  type SourceControlView,
} from '@koda/contracts/entities/code';
import { toIso, KodaError } from '../../kernel';
import type { WorkingCopy } from '../ports';
import type { ProjectsDeps } from './ports';
import { commands, contained, readPair } from './shared';
import { executableHeader } from './reveal';
import { linesOnHost } from './host-lines';
import { listNotes } from './notes';
import type { Catalog } from './catalog';

import { parseStatus, parseStats } from './parse-status';
export async function history(
  d: ProjectsDeps,
  w: WorkingCopy,
  signal?: AbortSignal,
  limit = 3,
  cursor?: string,
) {
  if (cursor && !/^\d{1,9}$/.test(cursor)) throw new KodaError('rpc.invalid_input');
  const offset = Number(cursor ?? 0);
  const raw = await commands(
    d,
    w.root,
    signal,
  )(
    [
      'log',
      '--no-ext-diff',
      '--no-textconv',
      '-z',
      '--format=%H%x00%an%x00%at%x00%B',
      '--skip=' + offset,
      '-n',
      String(limit + 1),
      '--',
    ],
    { acceptExit: [0, 128], maxBytes: 8388608 },
  );
  const lines = raw.data.split('\0'),
    items = [];
  for (let i = 0; i < lines.length - 1 && items.length < limit; i += 4) {
    items.push(
      GitCommitSchema.parse({
        sha: d.git.oid(lines[i] ?? '', w.format),
        author: d.redact(lines[i + 1] ?? '').slice(0, 1024),
        at: toIso(Number(lines[i + 2]) * 1000),
        message: d
          .redact(lines[i + 3] ?? '')
          .trimEnd()
          .slice(0, 65536),
      }),
    );
  }
  return { items, nextCursor: lines.length > limit * 4 + 1 ? String(offset + limit) : null };
}
async function stats(
  d: ProjectsDeps,
  signal: AbortSignal,
  run: ReturnType<typeof commands>,
  args: string[],
) {
  const { data } = await run(
    ['diff', '--no-ext-diff', '--no-textconv', '--numstat', '-z', ...args, '--'],
    { maxBytes: 16777216 },
  );
  return new Map(await parseStats(d.clock, data, signal));
}
type Listing = Awaited<ReturnType<typeof parseStatus>>;

async function mergeBase(
  d: ProjectsDeps,
  w: WorkingCopy,
  run: ReturnType<typeof commands>,
  s: Listing,
  remote: string,
  branch: string,
) {
  if (!s.head) return '';
  const head = d.git.oid(s.head, w.format);
  for (const ref of ['refs/remotes/' + remote + '/' + branch, 'refs/heads/' + branch]) {
    d.git.validate(ref, 'ref');
    if (s.branch !== 'HEAD' && ref === 'refs/heads/' + s.branch) return head;
    const result = await run(['merge-base', '--end-of-options', head, ref], {
      acceptExit: [0, 1, 128],
    });
    if (result.exitCode) continue;
    const base = d.git.oid(result.text, w.format);
    if (!s.upstream && base !== head)
      s.ahead = Number(
        (await run(['rev-list', '--count', '--end-of-options', ref + '..' + head, '--'])).text,
      );
    return base;
  }
  return '';
}
function equivalent(s: Listing, base: string, staged: boolean, working: boolean) {
  if (!base || base !== s.head) return;
  if (!staged && !s.changes.some((v) => v.status === 'conflicted')) return 'working';
  if (!working && s.changes.every((v) => v.status === 'modified')) return 'staged';
}
async function deltas(
  d: ProjectsDeps,
  signal: AbortSignal,
  run: ReturnType<typeof commands>,
  s: Listing,
  baseRead: Promise<string>,
) {
  const hasStaged = s.changes.some((v) => v.staged);
  const hasWorking = s.changes.some((v) => !v.staged && v.status !== 'untracked');
  const empty = new Map<string, { added: number; removed: number }>();
  const [base, unstaged] = await readPair(
    baseRead,
    hasWorking ? stats(d, signal, run, []) : Promise.resolve(empty),
  );
  const staged = hasStaged ? await stats(d, signal, run, ['--cached']) : empty;
  // Moving a modification into or out of the index can invalidate porcelain without moving HEAD.
  if (
    s.changes.some(
      (v) =>
        v.status === 'modified' && !v.previousPath && !(v.staged ? staged : unstaged).has(v.path),
    )
  )
    return;
  const match = equivalent(s, base, hasStaged, hasWorking);
  let totals = empty;
  if (match === 'working') totals = unstaged;
  else if (match === 'staged') totals = staged;
  else if (base) totals = await stats(d, signal, run, [base]);
  return { staged, unstaged, totals };
}
export async function status(
  d: ProjectsDeps,
  c: Catalog,
  w: WorkingCopy,
  signal: AbortSignal,
  attach = false,
) {
  const run = commands(d, w.root, signal);
  const baseBranch = c.tree(w.worktreeId).base_branch;
  const remote = c.row(w.repoId).remote_name;
  async function snapshot() {
    const out = await c.panelStatus.run(w.worktreeId, () =>
      run(
        [
          'status',
          '--porcelain=v2',
          '--branch',
          '--untracked-files=all',
          '--find-renames',
          '-z',
          ...(attach ? ['--ignored=matching'] : []),
        ],
        { maxBytes: 32 * 1024 * 1024 },
      ),
    );
    const s = await parseStatus(d.clock, out.data, signal);
    const base = mergeBase(d, w, run, s, remote, baseBranch);
    const counts = await deltas(d, signal, run, s, base);
    if (!counts) return;
    const recentCommits = s.head ? (await history(d, w, signal)).items : [];
    if (s.head && recentCommits[0]?.sha !== s.head) return;
    return { s, recentCommits, ...counts };
  }
  // A local commit can land between porcelain and log. Retry the reads before publishing.
  const fresh = (await snapshot()) ?? (await snapshot());
  if (!fresh) throw new KodaError('code.hash_stale');
  const { s, recentCommits, totals, staged, unstaged } = fresh;
  let added = 0,
    removed = 0;
  for (const stat of totals.values()) {
    added += stat.added;
    removed += stat.removed;
  }
  const changes = s.changes.slice(0, 10000);
  const untracked = changes.filter((change) => change.status === 'untracked');
  for (const change of changes) {
    if (change.status !== 'untracked')
      Object.assign(change, (change.staged ? staged : unstaged).get(change.path));
  }
  if (d.hostId !== undefined) {
    const lines = await linesOnHost(
      d,
      w.root,
      untracked.map(({ path }) => path),
      signal,
    );
    for (const change of untracked) {
      const count = lines.get(change.path);
      if (count === undefined) continue;
      change.added = count;
      added += count;
    }
    untracked.length = 0;
  }
  // Bound open handles and buffers even for repositories full of generated files.
  for (let i = 0; i < untracked.length; i += 8) {
    signal.throwIfAborted();
    await Promise.all(
      untracked.slice(i, i + 8).map(async (change) => {
        try {
          const file = await contained(d, w.root, change.path);
          const st = await d.workspace.lstat(file);
          if (!st) return;
          if (st.kind !== 'file' || (st.mode & 0o111) !== 0) change.revealOnly = true;
          if (st.kind !== 'file' || st.size > 1048576 || st.nlink > 1) return;
          const bytes = Buffer.from(
            await d.workspace.readFile(file, { offset: 0, length: 1048577 }),
          );
          if (executableHeader(bytes)) change.revealOnly = true;
          if (bytes.length > 1048576 || bytes.includes(0)) return;
          let lines = Number(bytes.length > 0 && bytes.at(-1) !== 10);
          for (const byte of bytes) if (byte === 10) lines++;
          change.added = lines;
          added += lines;
        } catch {
          // Files can move or disappear between the Git listing and the read.
        }
      }),
    );
  }
  const state: SourceControlView & { pushed: boolean } = {
    ...SourceControlStateSchema.parse({
      worktreeId: w.worktreeId,
      branch: s.branch,
      baseBranch,
      ahead: s.ahead,
      behind: s.behind,
      changes,
      truncated: s.changes.length > changes.length,
      recentCommits,
      notes: listNotes(d, w.worktreeId),
    }),
    pushed: s.upstream && s.ahead === 0,
  };
  return { state, added, removed, head: s.head, ignored: s.ignored };
}
