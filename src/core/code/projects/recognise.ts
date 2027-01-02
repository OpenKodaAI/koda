import { isKodaError, KodaError } from '../../kernel';
import type { WatchHandle } from '../../workspace';
import type { ProjectService } from '../ports';
import type { Catalog } from './catalog';
import { columns, facts, type Facts } from './discovery';
import { gitIn, surroundings } from './plain';
import type { ProjectsDeps } from './ports';
import { endForgeJob, reconcile } from './reconcile';
import { commands, exclusive } from './shared';

/**
 * A folder becomes a repository when somebody runs `git init` in it, and it is a folder again when
 * its `.git` goes. The project stays the same one, with its conversations and its tasks (ADR 0212).
 */

/** `git init` makes the folder first and its head last, so a look can come too early. */
const LOOKS_MS = [300, 2_000, 10_000];
const MOST_WATCHED = 20;

/** The rows follow what the folder says now. */
export function adopt(d: ProjectsDeps, c: Catalog, id: string, actual: Facts) {
  return d.db.write((tx) => {
    const r = c.row(id);
    if (r.git === actual.git) return false;
    const kept = actual.git ? r : undefined;
    const now = d.clock.now();
    const values = columns(d, r.path, actual, kept);
    tx.conn
      .prepare(
        `update repos set git=@git,object_format=@format,default_branch=@base,name=@name,
           owner=@owner,forge=@forge,forge_base_url=@forgeBase,forge_project_id=@forgeProject,
           updated_at=@now where id=@id`,
      )
      .run({ ...values, id, now });
    tx.conn
      .prepare(
        'update worktrees set base_branch=?,added=0,removed=0,updated_at=? where repo_id=? and is_primary=1',
      )
      .run(values.base, now, id);
    reconcile(d, c, tx, id, actual.trees);
    if (!actual.git) endForgeJob(d, tx, id);
    c.feed(tx, id, c.trees(id).find((t) => t.is_primary)?.id);
    return true;
  });
}

export function recognition(
  d: ProjectsDeps,
  c: Catalog,
  /** Who shows the head of a checkout has one to follow now. */
  changed: (worktreeId: string) => void = () => {},
) {
  const looking = exclusive();
  const watched = new Map<string, WatchHandle>();
  const waiting = new Map<string, () => void>();

  /** Looks at the folder, and says whether it changed since the last time. */
  function look(id: string, signal?: AbortSignal): Promise<boolean> {
    return looking.run(id, async () => {
      const { path, git } = c.row(id);
      const now = d.allowed(path) ? await gitIn(d, path) : undefined;
      if (git ? now !== 'none' : now !== 'repository') return false;
      let actual: Facts;
      try {
        actual = await facts(d, path, signal);
      } catch (error) {
        // Git is not there, or it does not read this repository. Until it does, this is a folder.
        if (isKodaError(error) && /^(?:git|tool)\./.test(error.code)) return false;
        throw error;
      }
      if (!adopt(d, c, id, actual)) return false;
      if (actual.git) release(id);
      for (const tree of c.trees(id)) changed(tree.id);
      return true;
    });
  }
  function later(id: string, n = 0) {
    waiting.get(id)?.();
    waiting.delete(id);
    const wait = LOOKS_MS[n];
    if (wait === undefined || !watched.has(id)) return;
    waiting.set(
      id,
      d.clock.setTimer(wait, () => {
        void look(id).then(
          (done) => done || later(id, n + 1),
          () => later(id, n + 1),
        );
      }),
    );
  }
  function release(id: string) {
    waiting.get(id)?.();
    waiting.delete(id);
    watched.get(id)?.[Symbol.dispose]();
    watched.delete(id);
  }
  return {
    look,
    release,
    /** While the app is open, a folder that somebody looks at says it when it gets a `.git`. */
    follow(id: string) {
      if (d.hostId !== undefined || watched.has(id) || c.row(id).git) return;
      try {
        const options = { recursive: false, ignore: [] };
        const handle = d.workspace.watch(c.row(id).path, options, ({ path }) => {
          if (path === null || path.split(/[\\/]/)[0] === '.git') later(id);
        });
        watched.set(id, handle);
      } catch {
        // The next look at the project finds it.
      }
      const [oldest] = watched.keys();
      if (watched.size > MOST_WATCHED && oldest !== undefined) release(oldest);
    },
    close() {
      for (const id of [...watched.keys()]) release(id);
    },
  };
}
export type Recognition = ReturnType<typeof recognition>;

/** `code.startGit`: what `git init` does, without the templates of anybody. */
export function startGit(
  d: ProjectsDeps,
  c: Catalog,
  recognise: Recognition,
): ProjectService['startGit'] {
  return ({ repoId }, { signal }) =>
    c.projects.run(repoId, async () => {
      if (!c.row(repoId).git && !(await recognise.look(repoId, signal))) {
        const { root } = c.primary(repoId);
        if (!(await surroundings(d, root)).canStartGit) throw new KodaError('code.path_denied');
        await commands(d, root, signal)(['init', '--quiet', '--template=']);
        if (!(await recognise.look(repoId, signal))) throw new KodaError('git.command_failed');
      }
      return { value: c.repo(repoId), changeSeq: d.feed.head() };
    });
}
