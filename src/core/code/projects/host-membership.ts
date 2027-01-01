import { isKodaError, KodaError, type Clock } from '../../kernel';
import type { Workspace } from '../../workspace';
import type { ProjectGit } from '../ports';
import { pathsOf } from './shared';

/**
 * Whether a folder of a host is still the checkout that its row names (L20 §5.4). It is what
 * `verifyLocal` asks here, over the network: together, and not again within a moment.
 */

const AGAIN_MS = 2_000;
const MAX_POINTER_BYTES = 8_192;

type Files = Pick<Workspace, 'platform' | 'realpath' | 'lstat' | 'readFile'>;
export interface Membership {
  /** The folder with the head and the index of a checkout. Throws when it is another one now. */
  gitDir(main: string, root: string, again?: boolean): Promise<string>;
}

const denied = () => new KodaError('code.path_denied');

export function hostMembership(workspace: Files, clock: Clock): Membership {
  const known = new Map<string, { at: number; found: Promise<string> }>();

  /** Asked at each look: what a new host runs is known after its first connection (R5620). */
  const paths = () => pathsOf({ workspace });

  async function pointer(file: string) {
    const [real, stat] = await Promise.all([workspace.realpath(file), workspace.lstat(file)]);
    if (real !== file || stat?.kind !== 'file' || stat.size > MAX_POINTER_BYTES) throw denied();
    const text = Buffer.from(await workspace.readFile(file))
      .toString()
      .replace(/\r?\n$/, '');
    if (!text || /[\r\n\0]/.test(text)) throw denied();
    return text;
  }
  async function folder(path: string) {
    const [real, stat] = await Promise.all([workspace.realpath(path), workspace.lstat(path)]);
    // A folder that is gone is not the same as one that somebody put a link in the place of.
    if (!stat) throw new KodaError('code.worktree_not_found');
    if (real !== path || stat.kind !== 'dir') throw denied();
  }
  async function look(main: string, root: string) {
    const { dirname, join, resolve } = paths();
    const common = join(main, '.git');
    if (main === root) {
      await Promise.all([folder(root), folder(common)]);
      return common;
    }
    const link = join(root, '.git');
    const [target] = await Promise.all([
      folder(root).then(() => pointer(link)),
      folder(main).then(() => folder(common)),
    ]);
    if (!target.startsWith('gitdir: ')) throw denied();
    const admin = resolve(root, target.slice(8));
    if (dirname(admin) !== join(common, 'worktrees')) throw denied();
    if (resolve(admin, await pointer(join(admin, 'gitdir'))) !== link) throw denied();
    return admin;
  }

  return {
    gitDir(main, root, again = false) {
      const key = `${main}\n${root}`;
      const last = known.get(key);
      const at = clock.now();
      if (!again && last && at - last.at < AGAIN_MS) return last.found;
      const found = look(main, root);
      known.set(key, { at, found });
      // Only what is right is kept.
      found.catch(() => {
        if (known.get(key)?.found === found) known.delete(key);
      });
      return found;
    },
  };
}

/** Git that looks at the folder first. A folder without a row, such as a new clone, has none. */
export function verifiedGit(
  git: ProjectGit,
  membership: Membership,
  mainOf: (root: string) => string | undefined,
): ProjectGit {
  async function checked<T>(cwd: string, work: () => Promise<T>): Promise<T> {
    const main = mainOf(cwd);
    if (main === undefined) return work();
    await membership.gitDir(main, cwd);
    try {
      return await work();
    } catch (error) {
      // The folder may have gone just now. Then this is what the caller has to hear.
      if (isKodaError(error) && error.code === 'tool.unavailable')
        await membership.gitDir(main, cwd, true);
      throw error;
    }
  }
  const { endpoint } = git;
  return {
    ...git,
    run: (i) => checked(i.cwd, () => git.run(i)),
    inspect: (cwd, signal) => checked(cwd, () => git.inspect(cwd, signal)),
    ...(endpoint ? { endpoint: (i) => checked(i.cwd, () => endpoint(i)) } : {}),
  };
}
