import { join } from 'node:path';
import type { ContextRun, EnvironmentFacts, EnvironmentRead } from '../../context';
import { isKodaError } from '../../kernel';
import type { M3Area } from './m3';
import type { HostRunsService } from './m10-host-runs';
import { plainText } from './runner-plain-file';
import type { Kernel } from './types';

/** What a run is told about the place where it works (L07 §5.1 rows 4 and 6). */

/** Well over the 8,000 tokens that the context takes of it. */
const MOST = 128 * 1024;
const FILES = ['AGENTS.md', 'CLAUDE.md'] as const;

function projectInstructions(root: string): EnvironmentFacts['projectInstructions'] {
  for (const file of FILES) {
    const text = plainText(join(root, file), MOST);
    if (text !== undefined) return { file, text };
  }
  return null;
}

export function runEnvironment(
  k: Kernel,
  deps: {
    /** Refuses the checkout of a project without trust, so nothing of it reaches the model. */
    scope: M3Area['guardrails']['scope'];
    /** This computer, read once by compose. */
    machine: { os: string; hostAlias: string };
    hosts?: () => Pick<HostRunsService, 'about' | 'instructionsOf'>;
  },
): EnvironmentRead {
  // A folder without Git is on no branch, and nothing tells the model of one.
  const branchOf = k.db.conn
    .prepare(
      `select w.branch from worktrees w join repos r on r.id = w.repo_id
        where w.id = ? and r.git = 1`,
    )
    .pluck();
  const nameOf = (id: string) => (branchOf.get(id) as string | null | undefined) ?? null;
  const { os, hostAlias } = deps.machine;
  /** The numbers of an old context are still read after its checkout went. No step starts there. */
  function scopeOf({ runId, sessionId, agentId }: ContextRun) {
    try {
      return deps.scope(runId, sessionId, agentId);
    } catch (error) {
      if (isKodaError(error)) return null;
      throw error;
    }
  }
  return {
    forRun(run) {
      const scope = scopeOf(run);
      const host = scope?.hostId ? deps.hosts?.().about(scope.hostId) : undefined;
      if (scope && host)
        return {
          ...host,
          workingDirectory: scope.cwd,
          outputDir: scope.outputDir,
          branch: scope.worktreeId ? nameOf(scope.worktreeId) : null,
          projectInstructions: scope.worktreeId
            ? (deps.hosts?.().instructionsOf(run.runId, scope.worktreeId) ?? null)
            : null,
        };
      const checkout = scope?.worktreeId;
      return {
        os,
        shell: os === 'win32' ? 'powershell' : 'bash',
        hostAlias,
        workingDirectory: scope?.cwd ?? null,
        branch: checkout ? nameOf(checkout) : null,
        projectInstructions: checkout && scope ? projectInstructions(scope.cwd) : null,
      };
    },
  };
}
