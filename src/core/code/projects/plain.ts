import type { PlainFolder } from '@koda/contracts/entities/code';
import { isKodaError, KodaError } from '../../kernel';
import type { ProjectGit } from '../ports';
import type { ProjectsDeps } from './ports';
import type { Repo } from './rows';
import { hash, inGroups, pathsOf } from './shared';

/** A project that is a folder without a Git repository (L20 §5.1, ADR 0212). */

/** What a person approves of Git in such a folder: that there is none. */
export const NO_REPOSITORY = hash('no repository');
/** In a column of a branch: none. Git says the same of a head that is on no branch. */
export const NO_BRANCH = 'HEAD';

type Review = Awaited<ReturnType<ProjectGit['inspect']>>;

/** `git init` writes these, and Git runs none of them. */
const WRITTEN_BY_INIT = /^(?:core|extensions)\.|\.sample$/i;

/**
 * Whether a repository that began in a trusted folder has what `git init` writes, and no more. Then
 * the yes for the folder holds. A hook, a remote or any other setting is for the person to read.
 */
export function nothingToReview(r: Repo, { entries, observations }: Review) {
  return (
    r.git_config_hash === NO_REPOSITORY &&
    entries.every(({ kind, name }) => kind === 'hook' && name.endsWith('.sample')) &&
    !!observations?.every(([name]) => WRITTEN_BY_INIT.test(name))
  );
}

/**
 * The folder is still there, no link took its place, and nothing in it is for Git. A `.git` that
 * came meanwhile leads Git to settings and hooks that nobody saw, so the yes of a person is not
 * for that.
 */
export async function plainReview(
  d: ProjectsDeps,
  root: string,
  otherwise: 'git.not_a_repository' | 'code.git_config_changed' = 'git.not_a_repository',
): Promise<Review> {
  const [real, stat] = await Promise.all([d.workspace.realpath(root), d.workspace.lstat(root)]);
  if (real !== root || stat?.kind !== 'dir') throw new KodaError('code.path_denied');
  if ((await gitIn(d, root)) !== 'none') throw new KodaError(otherwise);
  return { gitConfigHash: NO_REPOSITORY, entries: [] };
}

/**
 * What the folder says about Git. `other` is a `.git` that Koda does not work with, such as the
 * file of a submodule, and a folder that is away right now says nothing at all.
 */
export async function gitIn(d: ProjectsDeps, root: string) {
  const { join } = pathsOf(d);
  const git = join(root, '.git');
  const found = await d.workspace.lstat(git);
  if (!found) return (await d.workspace.lstat(root))?.kind === 'dir' ? 'none' : undefined;
  if (found.kind !== 'dir') return 'other';
  return (await d.workspace.lstat(join(git, 'HEAD'))) ? 'repository' : 'other';
}

/** Nobody can trust these folders, so nothing could ever work in them. */
export async function refuseForbidden(d: ProjectsDeps, root: string) {
  const inGit = root.split(/[\\/]/).some((name) => name.toLowerCase() === '.git');
  if (inGit || (await d.trust.forbidden(root))) throw new KodaError('folder.forbidden');
}

const MOST_LOOKED_AT = 200;
const MOST_NAMED = 20;
const MOST_LEVELS = 40;

/** The repository that a folder is part of. The home folder and what is above it do not count. */
async function inside(d: ProjectsDeps, root: string) {
  const { basename, dirname, join } = pathsOf(d);
  let at = dirname(root);
  for (let level = 0; level < MOST_LEVELS && at !== dirname(at); level += 1) {
    if (await d.trust.forbidden(at)) return undefined;
    if (await d.workspace.lstat(join(at, '.git'))) return basename(at);
    at = dirname(at);
  }
  return undefined;
}
async function contains(d: ProjectsDeps, root: string) {
  const { join } = pathsOf(d);
  const names = (await d.workspace.readNames(root)).sort().slice(0, MOST_LOOKED_AT);
  const found = await inGroups(names, async (name) => {
    if ((await d.workspace.lstat(join(root, name)))?.kind !== 'dir') return false;
    return !!(await d.workspace.lstat(join(root, name, '.git')));
  });
  return names.filter((_, i) => found[i]).slice(0, MOST_NAMED);
}

/** What the page of such a project says about it. A folder that is part of something is no offer. */
export async function surroundings(d: ProjectsDeps, root: string): Promise<PlainFolder> {
  const shown = (name: string) =>
    d
      .redact(name)
      .replace(/\p{Cc}/gu, '')
      .slice(0, 256) || '…';
  const [own, above, below] = await Promise.all([
    gitIn(d, root),
    inside(d, root),
    contains(d, root),
  ]);
  return {
    ...(above === undefined ? {} : { inside: shown(above) }),
    contains: below.map(shown),
    canStartGit: own === 'none' && above === undefined && below.length === 0,
  };
}

/** A host answers each of these questions over the network, so what it said holds for a while. */
const HOLDS_MS = 30_000;

/** The same for a page. What a folder does not tell now is left out, and the page works without. */
export function surroundingsOf(d: ProjectsDeps) {
  const said = new Map<string, { at: number; answer: PlainFolder }>();
  return async (root: string): Promise<PlainFolder | undefined> => {
    const last = said.get(root);
    if (last && d.hostId !== undefined && d.clock.now() - last.at < HOLDS_MS) return last.answer;
    try {
      const answer = await surroundings(d, root);
      said.set(root, { at: d.clock.now(), answer });
      return answer;
    } catch (error) {
      if (!isKodaError(error)) throw error;
      return undefined;
    }
  };
}
