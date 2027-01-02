import { useTranslation } from 'react-i18next';
import type { Agent } from '@/domain';
import { toast } from '@/design-system/primitives';
import { legacyEntityId, type TaskView } from '@/services';
import { hasGit, useProjects } from '@/services/code';
import { AutomationHint } from './AutomationHint';
import { CreateBranch } from './CreateBranch';
import { DevBranchRow } from './DevBranchRow';
import { DevPullRow } from './DevPullRow';
import { DevRunRow } from './DevRunRow';
import { DrawerSection } from './DrawerSection';
import { SuggestionRow } from './SuggestionRow';

export interface DevelopmentSectionProps {
  task: TaskView;
  agentMap: Map<string, Agent>;
}

/**
 * Where the implementation stands: branch, pull request and the agent's run, what someone else
 * made that names the task, then what the workflow will do next.
 */
export function DevelopmentSection({ task, agentMap }: DevelopmentSectionProps) {
  const { t } = useTranslation('tasks');
  const dev = task.development;
  const { data: projects } = useProjects();
  const repo = task.repoId
    ? projects?.find((project) => project.id === legacyEntityId(task.repoId!))
    : undefined;
  const plain = repo !== undefined && !hasGit(repo);
  const suggestions = task.linkSuggestions ?? [];

  const copyBranch = (name: string) => {
    void navigator.clipboard?.writeText(name);
    toast({ title: t('dev.branchCopied', { name }), tone: 'success' });
  };

  return (
    <DrawerSection title={t('dev.title')}>
      <div className="-mx-2 flex flex-col">
        {dev?.pull ? <DevPullRow pull={dev.pull} host={repo?.host} /> : null}
        {dev?.branch ? (
          <DevBranchRow branch={dev.branch} onCopy={() => copyBranch(dev.branch!.name)} />
        ) : null}
        {dev?.run ? <DevRunRow run={dev.run} agent={agentMap.get(dev.run.agentId)} /> : null}
        {suggestions.length > 0 ? (
          <ul aria-label={t('suggestion.title')}>
            {suggestions.map((suggestion) => (
              <SuggestionRow key={suggestion.id} taskId={task.id} suggestion={suggestion} />
            ))}
          </ul>
        ) : null}
      </div>
      {dev?.branch || dev?.pull ? null : (
        <div className="flex min-h-8 items-center gap-2.5 text-sm text-fg-muted">
          <span className="min-w-0 flex-1 truncate">{t(plain ? 'dev.noGit' : 'dev.empty')}</span>
          {plain ? null : <CreateBranch task={task} />}
        </div>
      )}
      <AutomationHint task={task} />
    </DrawerSection>
  );
}
