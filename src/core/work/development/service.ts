import { KodaError } from '../../kernel';
import { rebuild } from './consume';
import { createImported, importedTask } from './issues';
import type { DevelopmentModule } from './index';
import { branchName, ownerOf } from './names';
import type { DevelopmentDeps } from './ports';

/** The commands of L17 §3.2 that reach a project or a forge. */
export function developmentServices(deps: DevelopmentDeps): DevelopmentModule['services'] {
  const { board, db } = deps;

  function projectFor(taskRepo: string | null, asked: string | undefined) {
    const trusted = deps.projects.trusted();
    const withGit = trusted.filter((one) => deps.projects.get(one)?.git);
    const id = asked ?? taskRepo ?? (withGit.length === 1 ? withGit[0] : undefined);
    if (id === undefined) throw new KodaError('tasks.repo_required');
    const project = deps.projects.get(id);
    if (!project) throw new KodaError('code.repo_not_found');
    if (!project.git) throw new KodaError('git.not_a_repository');
    if (!trusted.includes(id)) throw new KodaError('code.untrusted');
    return project;
  }

  return {
    async createBranch({ id, repoId, base }) {
      const task = board.reads.find(id);
      if (!task) throw new KodaError('tasks.not_found');
      const project = projectFor(task.repo_id, repoId);
      const agent = task.assignee_agent_id;
      const owner = ownerOf(
        agent === null ? undefined : deps.agents.name(agent),
        deps.branchPrefix(),
      );
      const branch = branchName(task, owner);
      // `git.branch_created` links it: the key in its name survives a crash at any point.
      await deps.projects.createBranch(project.id, branch, base ?? project.defaultBranch);
      return { value: { branch }, changeSeq: deps.feed.head() };
    },

    async importIssue({ repoId, number, assigneeAgentId }, caller) {
      const assignee = assigneeAgentId ?? null;
      if (assignee !== null) {
        if (deps.agents.name(assignee) === undefined) throw new KodaError('tasks.agent_not_found');
        if (!deps.agents.works(assignee)) throw new KodaError('agent.archived');
      }
      const once = () => {
        const known = importedTask(deps, repoId, number);
        if (known) throw new KodaError('tasks.already_imported', { params: { taskId: known.id } });
      };
      once();
      const signal = caller.signal ?? new AbortController().signal;
      const issue = await deps.forge.readIssue(repoId, number, signal);
      return db.write((tx) => {
        once();
        const task = createImported(deps, tx, issue, { repoId, assignee });
        return { value: board.reads.detail(task.id), changeSeq: deps.feed.head() };
      });
    },

    rebuildDevelopment: () =>
      db.write((tx) => {
        rebuild(deps, tx);
        return { value: { ok: true as const }, changeSeq: deps.feed.head() };
      }),
  };
}
