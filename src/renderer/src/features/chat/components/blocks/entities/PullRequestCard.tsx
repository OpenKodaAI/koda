import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from 'lucide-react';
import { pullInput, useProject } from '@/services/code';
import { Link, useNavigate } from 'react-router';
import type { PullRequest } from '@/domain';
import { Button, toast } from '@/design-system/primitives';
import { legacyEntityId, useCommand, useQuery } from '@/services';
import { cn } from '@/shared/lib/cn';
import { BlockCard } from '../BlockCard';
import { useBlocksT } from '../use-blocks-t';
import { ChecksLine } from './ChecksLine';
import { EntitySkeleton, EntityUnavailable } from './EntityState';
import { Reviewers } from './Reviewers';

/** The state is told once: by the coloured icon (the text beside it stays quiet). */
const stateStyle: Record<PullRequest['state'], { icon: typeof GitPullRequest; text: string }> = {
  open: { icon: GitPullRequest, text: 'text-success' },
  draft: { icon: GitPullRequestDraft, text: 'text-fg-muted' },
  merged: { icon: GitMerge, text: 'text-ai' },
  closed: { icon: GitPullRequestClosed, text: 'text-danger' },
};

export interface PullRequestCardProps {
  repoId: string;
  number: number;
}

/** PR reference: state, number and title, branches, size, checks, reviewers and actions. */
export function PullRequestCard({ repoId, number }: PullRequestCardProps) {
  const { t } = useBlocksT();
  const navigate = useNavigate();
  const resource = useQuery('code.getPull', pullInput(repoId, number));
  const auto = useCommand('code.setAutoMerge');
  const repo = useProject(repoId);
  if (resource.status === 'loading') return <EntitySkeleton label={t('entity.loading')} />;
  const pr = resource.status === 'ready' ? resource.data : undefined;
  const queued = pr?.autoMerge === true;
  if (!pr) return <EntityUnavailable text={t('entity.prUnavailable', { repo: repoId, number })} />;

  const style = stateStyle[pr.state];
  const href = `/code/${legacyEntityId(pr.repoId)}/pulls/${pr.number}`;
  const canMerge = pr.state === 'open' || pr.state === 'draft';

  const queueMerge = async () => {
    const result = await auto.run({
      ...pullInput(repoId, number),
      enabled: true,
      method: 'squash',
    });
    if (result?.autoMerge) toast({ title: t('pr.queuedToast', { number }), tone: 'success' });
  };
  return (
    <BlockCard narrow className="flex flex-col gap-3 p-4">
      <div className="flex min-w-0 items-start gap-2.5">
        <style.icon
          strokeWidth={1.75}
          className={cn('mt-0.5 size-4 shrink-0', style.text)}
          aria-hidden
        />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <Link to={href} className="flex min-w-0 items-baseline gap-2 rounded-xs hover:underline">
            <span className="truncate text-sm font-medium text-fg">{pr.title}</span>
            <span className="shrink-0 font-mono text-xs text-fg-muted">#{pr.number}</span>
          </Link>
          <p className="flex min-w-0 items-center gap-1.5 text-xs text-fg-muted">
            <span className="shrink-0">{t(`pr.state.${pr.state}`)}</span>
            <span aria-hidden>·</span>
            <span className="truncate font-mono">
              {pr.sourceBranch} → {pr.targetBranch}
            </span>
            <span className="shrink-0 font-mono text-success">
              {pr.added === null ? '—' : '+' + pr.added}
            </span>
            <span className="shrink-0 font-mono text-danger">
              {pr.removed === null ? '—' : '−' + pr.removed}
            </span>
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pl-6.5 text-xs text-fg-secondary">
        <ChecksLine checks={pr.checks} />
        <Reviewers reviewers={pr.reviewers} />
      </div>
      <div className="flex items-center justify-end gap-1.5">
        <Button size="sm" variant="ghost" onClick={() => navigate(href)}>
          {t('pr.review')}
        </Button>
        {canMerge ? (
          <Button
            size="sm"
            variant={queued ? 'secondary' : 'primary'}
            icon={<GitMerge strokeWidth={1.75} />}
            loading={auto.state === 'pending'}
            disabled={
              queued || pr.state === 'draft' || !repo.data || repo.data.host === 'bitbucket'
            }
            onClick={() => void queueMerge()}
          >
            {queued ? t('pr.queued') : t('pr.mergeWhenReady')}
          </Button>
        ) : null}
      </div>
    </BlockCard>
  );
}
