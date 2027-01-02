import type { createProjects } from '../../code';
import type { createForge } from '../../forge';
import type { FocusedCode } from '../../status';
import type { Kernel } from './types';

/** The characters of a commit that a person reads (L22 AC 16). */
const SHORT_SHA = 7;

interface WorktreeRow {
  repo_id: string;
  branch: string;
  forge: string;
  git: number;
}

/** The branch and the checks of the worktree on screen (L22 §5.2), from L20's rows. */
export function createFocusedCode(
  k: Kernel,
  deps: {
    projects: Pick<ReturnType<typeof createProjects>, 'heads'>;
    forge: Pick<ReturnType<typeof createForge>, 'branchChecks' | 'visible'>;
  },
): FocusedCode {
  const { heads } = deps.projects;
  const row = k.db.conn.prepare<[string], WorktreeRow>(
    `select w.repo_id, w.branch, r.forge, r.git from worktrees w join repos r on r.id = w.repo_id
      where w.id = ?`,
  );
  const conversation = k.db.conn
    .prepare<[string], string | null>('select worktree_id from conversations where id = ?')
    .pluck();
  return {
    ofConversation: (id) => conversation.get(id) ?? null,
    follow(id) {
      const found = row.get(id);
      const releases = [heads.hold(id)];
      if (found && found.forge !== 'local')
        releases.push(deps.forge.visible(found.repo_id, { checksOf: id }));
      return () => {
        for (const release of releases) release();
      };
    },
    worktree(id) {
      const found = row.get(id);
      // The status bar names a branch, and a folder without Git has none.
      if (!found?.git) return null;
      const head = heads.head(id);
      // No branch is checked out: the commit names the place.
      const branch = found.branch === 'HEAD' && head ? head.slice(0, SHORT_SHA) : found.branch;
      const base = { worktreeId: id, branch };
      if (found.forge === 'local') return base;
      const ci = head ? deps.forge.branchChecks(found.repo_id, id, head) : 'unknown';
      return ci === undefined ? base : { ...base, ci };
    },
    onChanged: heads.onChanged,
  };
}
