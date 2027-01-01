import { ArrowLeft } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { PipelineView as Pipeline } from '@/services/code';
import { defaultJob, rerunIds, canRerun } from '../lib/pipeline';
import { useCommand, legacyEntityId } from '@/services';
import { projectInput, type Project } from '@/services/code';
import { ProjectSettings } from '../projects/ProjectSettings';
import { CommandError } from '../shared/CommandError';
import { useAgents } from '../hooks/use-agents';
import { CheckGlyph } from '../shared/CheckGlyph';
import { useAttemptExplanation } from './use-attempt-explanation';
import { JobLogPanel } from './JobLogPanel';
import { PipelineGraph } from './PipelineGraph';
import { FailureHelp } from './FailureHelp';
import { PipelineActions } from './PipelineActions';
import { PipelineFacts } from './PipelineFacts';

export interface PipelineDetailProps {
  pipeline: Pipeline;
  repo: Project;
}

/** Run summary, actions, stage graph and the selected job's log. */
export function PipelineDetail({ pipeline, repo }: PipelineDetailProps) {
  const { t } = useTranslation('code');
  const rerun = useCommand('code.rerunChecks');
  const cancel = useCommand('code.cancelPipeline');
  const explanation = useAttemptExplanation(repo, pipeline);
  const [settings, showSettings] = useState(false);
  const input = { ...projectInput(repo.id), pipelineId: pipeline.id };
  const agents = useAgents();
  const agent = repo.ciAgentId ? agents.byId.get(legacyEntityId(repo.ciAgentId)) : undefined;
  const busy = rerun.state === 'pending' || cancel.state === 'pending';
  const jobs = pipeline.stages.flatMap((stage) =>
    stage.jobs.map((job) => ({ job, stage: stage.name })),
  );
  const [selection, select] = useState<{ id: string; name: string }>();
  // A retry can replace the job ids: follow the same job by name before the default one.
  const selected =
    jobs.find(({ job }) => job.id === selection?.id) ??
    jobs.find(({ job }) => job.name === selection?.name) ??
    jobs.find(({ job }) => job.id === defaultJob(pipeline)?.id);
  if (selected && selected.job.id !== selection?.id) select(selected.job);
  const failed = jobs.filter(({ job }) => job.status === 'failure').map(({ job }) => job);
  const active = jobs.some(({ job }) => job.status === 'running' || job.status === 'queued');
  const all = jobs.map(({ job }) => job);
  const github = repo.host === 'github';
  const rerunDisabled = busy || !canRerun(repo.host);
  // GitHub runs a whole workflow again. Elsewhere each job is named, up to a thousand.
  const within = (count: number) => count > 0 && (github || count <= 1000);
  function retry(failedOnly: boolean) {
    const ids = rerunIds(repo.host, pipeline.id, failedOnly ? failed : all);
    if (ids.length) void rerun.run({ ...projectInput(repo.id), ids, failedOnly });
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="flex flex-col gap-2 border-b border-line px-6 pt-4 pb-4">
        <Link
          to={`/code/${repo.id}/pipelines`}
          className="inline-flex w-fit items-center gap-1 text-xs text-fg-muted hover:text-fg"
        >
          <ArrowLeft strokeWidth={1.75} className="size-3.5" />
          {t('pipelines.back')}
        </Link>
        <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
          <div className="flex min-w-60 flex-1 items-start gap-2.5">
            <CheckGlyph status={pipeline.status} size={18} className="mt-1" />
            <h2 className="line-clamp-2 min-w-0 text-xl font-medium text-fg">
              {pipeline.commitMessage}
            </h2>
          </div>
          <PipelineActions
            repoId={repo.id}
            pipelineId={pipeline.id}
            failed={failed.map((job) => job.id)}
            active={active}
            busy={busy}
            canRerunFailed={!rerunDisabled && within(failed.length)}
            canRerunAll={!rerunDisabled && !active && within(jobs.length)}
            onCancel={() => void cancel.run(input)}
            onRerun={retry}
          />
        </div>
        <PipelineFacts pipeline={pipeline} github={github} />
        <CommandError error={rerun.error ?? cancel.error ?? explanation.error} />
        {pipeline.status === 'failure' && (
          <FailureHelp
            pipeline={pipeline}
            agentId={repo.ciAgentId}
            agent={agent}
            explanation={explanation}
            onChoose={() => showSettings(true)}
          />
        )}
      </div>
      <PipelineGraph
        pipeline={pipeline}
        selectedJobId={selected?.job.id}
        onSelectJob={(id) => select(jobs.find(({ job }) => job.id === id)?.job)}
      />
      {selected ? (
        <JobLogPanel
          key={selected.job.id + selected.job.status}
          repoId={repo.id}
          github={github}
          busy={rerunDisabled}
          job={selected.job}
          stage={selected.stage}
          onRerun={() =>
            void rerun.run({ ...projectInput(repo.id), ids: [selected.job.id], failedOnly: false })
          }
        />
      ) : null}
      {settings && <ProjectSettings repoId={repo.id} onClose={() => showSettings(false)} />}
    </div>
  );
}
