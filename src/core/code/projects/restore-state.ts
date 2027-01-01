import { createHash } from 'node:crypto';
import { KodaError } from '../../kernel';
import type { WorkspaceStat } from '../../workspace';
import type { WorkingCopy } from '../ports';
import type { ProjectsDeps } from './ports';
import { obstacles, pathsOf, type commands } from './shared';
import { absent, type Change } from './checkpoint-delta';
import { eligiblePaths } from './checkpoint-exclusions';

type Run = ReturnType<typeof commands>;
type Content = { oid: string; mode: string; sha256: string };
type State = Content | 'dir' | 'other' | null;
/** `kept`: something of the user's stands in the way, so the path stays as it is, even if forced. */
type Observation = { state: State; kept: boolean };

/** The bytes Git stores for a link are its target, with `/` separators on Windows. */
async function linkBytes(d: ProjectsDeps, file: string) {
  const target = await d.workspace.readLink(file);
  return Buffer.from(d.workspace.platform === 'win32' ? target.replaceAll('\\', '/') : target);
}

async function content(
  d: ProjectsDeps,
  w: WorkingCopy,
  path: string,
  stat: WorkspaceStat,
  expected: string | null,
  run: Run,
): Promise<Content> {
  const link = stat.kind === 'symlink';
  const file = pathsOf(d).join(w.root, path);
  const bytes = link ? await linkBytes(d, file) : await d.workspace.readFile(file);
  let oid = createHash(w.format)
    .update('blob ' + bytes.byteLength + '\0')
    .update(bytes)
    .digest('hex');
  if (expected && oid !== expected && !link) {
    const hashed = await run(['hash-object', '--stdin', '--path=' + path], { stdin: bytes });
    oid = d.git.oid(hashed.text, w.format);
  }
  return {
    oid,
    mode: link ? '120000' : stat.mode & 0o111 ? '100755' : '100644',
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

function differs(d: ProjectsDeps, state: State, expected: Change) {
  if (state === null || state === 'dir') return expected.oid !== null;
  if (state === 'other' || state.oid !== expected.oid) return true;
  return d.workspace.platform !== 'win32' && state.mode !== expected.mode;
}

/** Compares each eligible path with the end tree and finds what a restore must not remove. */
export async function observe(
  d: ProjectsDeps,
  w: WorkingCopy,
  run: Run,
  delta: ReadonlyMap<string, Change>,
  candidates: string[],
) {
  const { join } = pathsOf(d);
  const obstacle = obstacles(d, w.root);
  const eligible = await eligiblePaths(d, w, candidates, obstacle);
  const chosen = new Set(eligible);

  async function holdsOtherFiles(dir: string): Promise<boolean> {
    for (const name of await d.workspace.readNames(join(w.root, dir))) {
      const child = dir + '/' + name;
      const stat = await d.workspace.lstat(join(w.root, child));
      if (!stat) continue;
      if (stat.kind === 'dir' ? await holdsOtherFiles(child) : !chosen.has(child)) return true;
    }
    return false;
  }
  async function look(path: string, change: Change): Promise<Observation> {
    const above = await obstacle(path);
    if (above) {
      const inTheWay = above.kind === 'symlink' || (above.kind && change.from !== absent);
      return { state: null, kept: !!inTheWay && !chosen.has(above.path) };
    }
    const stat = await d.workspace.lstat(join(w.root, path));
    if (!stat) return { state: null, kept: false };
    if (stat.kind === 'other') return { state: 'other', kept: false };
    if (stat.kind === 'dir')
      return { state: 'dir', kept: change.from === absent || (await holdsOtherFiles(path)) };
    return { state: await content(d, w, path, stat, change.oid, run), kept: false };
  }

  const observations: [string, State, boolean][] = [];
  const conflicts: string[] = [];
  const selected: string[] = [];
  for (const path of eligible) {
    const change = delta.get(path);
    if (!change) throw new KodaError('rewind.no_checkpoint');
    const { state, kept } = await look(path, change);
    observations.push([path, state, kept]);
    if (!kept) selected.push(path);
    if (kept || differs(d, state, change)) conflicts.push(path);
  }
  return { observations, conflicts, selected };
}
