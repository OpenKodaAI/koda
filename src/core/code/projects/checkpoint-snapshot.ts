import { utimes, writeFile } from 'node:fs/promises';
import { KodaError } from '../../kernel';
import type { GitCheckpoint, WorkingCopy } from '../ports';
import type { ProjectsDeps } from './ports';
import { parseStatus } from './parse-status';
import { commands, inGroups, located, paths, pathsOf } from './shared';

/** Copies the index on its own computer, with its time. */
export type IndexCopy = (from: string, to: string) => Promise<void>;

const maxFile = 10 * 1024 * 1024;

async function copyIndex(
  d: ProjectsDeps,
  w: WorkingCopy,
  signal: AbortSignal,
  index: string,
  copy?: IndexCopy,
) {
  const { join, resolve } = pathsOf(d);
  const real = await commands(d, w.root, signal)(['rev-parse', '--git-path', 'index']);
  const file = resolve(w.root, real.text);
  const main = join(w.mainRoot, '.git');
  if (
    file !== join(main, 'index') &&
    !(
      file.startsWith(join(main, 'worktrees') + (d.workspace.platform === 'win32' ? '\\' : '/')) &&
      /[\\/]index$/.test(file)
    )
  )
    throw new KodaError('code.path_denied');
  if ((await d.workspace.realpath(file)) !== file) throw new KodaError('code.path_denied');
  const stat = await d.workspace.lstat(file);
  if (!stat) return;
  if (copy) return copy(file, index);
  await writeFile(index, await d.workspace.readFile(file), { mode: 0o600, flag: 'wx', signal });
  // Git reads a file again when its entry is not older than the index (R4139). A copy with the
  // time of now would let an edit of the same length pass as unchanged.
  const time = Math.floor(stat.mtimeMs / 1000);
  await utimes(index, time, time);
}
const status = [
  'status',
  '--porcelain=v2',
  '--ignored=matching',
  '--untracked-files=all',
  '--no-renames',
  '-z',
] as const;

/** Adds what Git can read. False when a file was left out, for instance for its permissions. */
async function add(
  d: ProjectsDeps,
  w: WorkingCopy,
  run: ReturnType<typeof commands>,
  untracked: string[],
) {
  const accept = { acceptExit: [0, 1] };
  let { exitCode } = await run(['add', '--ignore-errors', '-u', '--'], accept);
  for (let attempt = 0; untracked.length; attempt++) {
    // Git refuses the whole list when one of its files is gone, so look again and retry.
    const last = attempt === 2;
    const result = await run(
      ['add', '--ignore-errors', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'],
      { ...paths(untracked), acceptExit: last ? [0, 1] : [0, 1, 128] },
    );
    if (result.exitCode !== 128) {
      exitCode ||= result.exitCode;
      break;
    }
    const found = await Promise.all(
      untracked.map((path) => d.workspace.lstat(pathsOf(d).join(w.root, path))),
    );
    untracked = untracked.filter((_, i) => found[i]);
  }
  return exitCode === 0;
}

export async function snapshot(
  d: ProjectsDeps,
  w: WorkingCopy,
  signal: AbortSignal,
  index: string,
  copy?: IndexCopy,
) {
  await copyIndex(d, w, signal, index, copy);
  const run = commands(d, w.root, signal, index);
  const list = async () => {
    const { data } = await run(status, { maxBytes: 32 * 1024 * 1024 });
    return parseStatus(d.clock, data, signal);
  };
  const { changes, ignored } = await list();
  const skipped: GitCheckpoint['skipped'] = [];
  const include: string[] = [];
  const untracked = changes.filter(({ status }) => status === 'untracked');
  // Together, since a host answers each question over the network.
  const looked = await inGroups(untracked, async ({ path }) => {
    signal.throwIfAborted();
    const file = located(d, w.root, path);
    return { path, file, stat: file && (await d.workspace.lstat(file)) };
  });
  for (const { path, file, stat } of looked) {
    if (file && !stat) continue;
    if (!stat || stat.kind === 'dir') {
      skipped.push({ path, size: null });
      continue;
    }
    if (stat.size > maxFile) skipped.push({ path, size: stat.size });
    else include.push(path);
  }
  if (!(await add(d, w, run, include))) {
    const known = new Set(skipped.map(({ path }) => path));
    for (const { path, staged } of (await list()).changes) {
      if (staged || known.has(path)) continue;
      const file = located(d, w.root, path);
      const stat = file ? await d.workspace.lstat(file) : null;
      skipped.push({ path, size: stat?.size ?? null });
    }
  }
  const treeSha = d.git.oid((await run(['write-tree'])).text, w.format);
  return { treeSha, skipped, excluded: ignored.concat(skipped.map((f) => f.path)) };
}
