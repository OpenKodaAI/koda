import { CircleCheck, ExternalLink, GitBranch } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useQuery, useConnection, useCommand, coreEntityId, legacyEntityId } from '@/services';
import { lastValue, pullInput, type Project } from '@/services/code';
import { NewWorktreeDialog } from '../projects/NewWorktreeDialog';
import { CommandError } from '../shared/CommandError';
import { BrandIcon } from '@/design-system/brands';
import { AgentAvatar } from '@/design-system/mascots';
import { Button, Drawer, KeyValue, Timestamp } from '@/design-system/primitives';
import { useAgents } from '../hooks/use-agents';
import { CodeQueryState } from '../shared/CodeQueryState';
import { LabelTag } from '../shared/LabelTag';
import { Markdown } from '../shared/Markdown';
import { AssignMenu } from './AssignMenu';
import { IssueComments } from './IssueComments';

export interface IssueDrawerProps {
  repo: Project;
  number: number;
  onClose: () => void;
}
export function IssueDrawer({ repo, number, onClose }: IssueDrawerProps) {
  const { t } = useTranslation('code');
  const { byId } = useAgents();
  const input = pullInput(repo.id, number);
  const query = useQuery('code.getIssue', input);
  const issue = lastValue(query);
  const assign = useCommand('code.assignIssue');
  const { capabilities } = useConnection();
  const available = issue?.assignmentAvailable === true && !!capabilities?.has('code.assignIssue');
  const [created, setCreated] = useState<{
    agentId: string;
    taskId: string;
    worktreeId: string;
    number: number;
    repoId: string;
  }>();
  const [newTree, setNewTree] = useState(false);
  const receipt = created?.repoId === repo.id && created.number === number ? created : undefined;
  const assigneeId = receipt?.agentId ?? issue?.assigneeAgentId;
  const assignee = assigneeId ? byId.get(legacyEntityId(assigneeId)) : undefined;
  async function onAssign(agentId: string) {
    if (!issue || !available || query.error) return;
    const result = await assign.run({ ...input, agentId: coreEntityId('agt', agentId) });
    if (result) setCreated({ ...result, agentId, number, repoId: repo.id });
  }
  return (
    <Drawer
      open
      onOpenChange={(next) => !next && onClose()}
      width={480}
      closeLabel={t('common:actions.close')}
      title={issue ? `#${issue.number} ${issue.title}` : t('tabs.issues')}
      description={issue ? t(`issues.source.${issue.source}`) : undefined}
      footer={
        issue ? (
          <>
            {issue.url ? (
              <Button asChild variant="ghost" icon={<ExternalLink strokeWidth={1.75} />}>
                <a href={issue.url} target="_blank" rel="noreferrer">
                  {t('issues.openInBrowser')}
                </a>
              </Button>
            ) : (
              <Button variant="ghost" disabled>
                {t('issues.openInBrowser')}
              </Button>
            )}
            <AssignMenu
              disabled={!available || !!receipt || !!query.error}
              loading={assign.state === 'pending'}
              onAssign={(id) => void onAssign(id)}
            />
          </>
        ) : null
      }
    >
      <CodeQueryState query={query} />
      <CommandError error={assign.error} />
      {issue ? (
        <div className="flex flex-col gap-5">
          <Button icon={<GitBranch strokeWidth={1.75} />} onClick={() => setNewTree(true)}>
            {t('trees.new')}
          </Button>
          {newTree && (
            <NewWorktreeDialog
              repoId={repo.id}
              defaultBranch={repo.defaultBranch}
              initial={{ kind: 'issue', number }}
              onClose={() => setNewTree(false)}
            />
          )}
          {!available && <p className="text-xs text-fg-muted">{t('issues.unavailable')}</p>}
          <div className="flex items-center gap-2 text-xs text-fg-muted">
            <BrandIcon brand={issue.source} size={14} label={null} />
            <span>{t('issues.openedBy', { name: issue.author })}</span>
            <span aria-hidden>·</span>
            <Timestamp date={issue.createdAt} />
          </div>
          <Markdown className="text-base">{issue.body}</Markdown>
          <div className="flex flex-wrap gap-1">
            {issue.labels.map((label) => (
              <LabelTag key={label.name} name={label.name} hue={label.hue} />
            ))}
          </div>
          <KeyValue
            divided
            items={[
              { label: t('issues.state'), value: t(`issues.stateSingular.${issue.state}`) },
              {
                label: t('issues.assignee'),
                value: assignee ? (
                  <span className="inline-flex items-center gap-1.5">
                    <AgentAvatar agent={assignee} size="sm" showStatus={false} label={null} />
                    {assignee.name}
                  </span>
                ) : (
                  <span className="text-fg-muted">{t('issues.unassigned')}</span>
                ),
              },
            ]}
          />
          {receipt ? (
            <div className="flex animate-fade-up flex-col gap-2 rounded-2xl bg-success-soft p-4 text-sm">
              <span className="inline-flex items-center gap-1.5 font-medium text-success">
                <CircleCheck strokeWidth={1.75} className="size-4" />
                {t('issues.assigned', { name: assignee?.name ?? '' })}
              </span>
              <span className="inline-flex items-center gap-1.5 text-xs text-fg-secondary">
                <GitBranch strokeWidth={1.75} className="size-3.5" />
                <Link to={`/code/${repo.id}/changes/${legacyEntityId(receipt.worktreeId)}`}>
                  {t('issues.viewWorktree')}
                </Link>
              </span>
              <Link
                to={`/tasks/${receipt.taskId}`}
                className="text-xs text-fg-secondary underline underline-offset-2 hover:text-fg"
              >
                {t('issues.viewTask')}
              </Link>
            </div>
          ) : null}
          <IssueComments comments={issue.comments} />
          {issue.commentCount != null && issue.commentCount > issue.comments.length && (
            <p className="text-xs text-fg-muted">
              {t('issues.partial', { shown: issue.comments.length, total: issue.commentCount })}
            </p>
          )}
        </div>
      ) : null}
    </Drawer>
  );
}
