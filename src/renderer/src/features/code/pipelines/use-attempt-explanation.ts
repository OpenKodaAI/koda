import { useState } from 'react';
import { useCommand } from '@/services';
import { projectInput, type PipelineView, type Project } from '@/services/code';

/** A forge can reuse the run id and original start time when only failed jobs are retried. */
function attemptOf(repoId: string, pipeline: PipelineView) {
  const jobs =
    pipeline.status === 'failure'
      ? pipeline.stages.flatMap((stage) => stage.jobs.map((job) => job.id)).sort()
      : null;
  const { id, attemptKey, commitSha, startedAt } = pipeline;
  return JSON.stringify([repoId, id, attemptKey, commitSha, startedAt, jobs]);
}

/** What the user opened: the saved summary, or a live explanation by its id. */
type Opened = { id?: string };

/**
 * The explanation of the current attempt (L20 §9.5). Everything is stored under the attempt that
 * asked for it, so a late reply or an earlier error never shows on a newer one.
 */
export function useAttemptExplanation(repo: Project, pipeline: PipelineView) {
  const attempt = attemptOf(repo.id, pipeline);
  const command = useCommand('code.explainFailure');
  const [asked, setAsked] = useState<string>();
  const [byAttempt, setByAttempt] = useState<Record<string, Opened | undefined>>({});
  const set = (value?: Opened) => setByAttempt((all) => ({ ...all, [attempt]: value }));
  const current = asked === attempt;
  async function explain() {
    setAsked(attempt);
    const result = await command.run({ ...projectInput(repo.id), pipelineId: pipeline.id });
    if (result) set({ id: result.explanationId });
  }
  return {
    explain,
    pending: current && command.state === 'pending',
    error: current ? command.error : undefined,
    opened: byAttempt[attempt],
    openSaved: () => set({}),
    close: () => set(undefined),
  };
}
