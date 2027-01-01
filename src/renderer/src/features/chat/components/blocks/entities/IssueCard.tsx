import { CircleDot, MessageSquare } from 'lucide-react';
import { Link } from 'react-router';
import { BrandIcon } from '@/design-system/brands';
import { Tag } from '@/design-system/primitives';
import { legacyEntityId, useQuery } from '@/services';
import { pullInput } from '@/services/code';
import { BlockCard } from '../BlockCard';
import { useBlocksT } from '../use-blocks-t';
import { EntitySkeleton, EntityUnavailable } from './EntityState';

export interface IssueCardProps {
  repoId: string;
  number: number;
}

/** Issue reference: source glyph, number, title, labels. */
export function IssueCard({ repoId, number }: IssueCardProps) {
  const { t } = useBlocksT();
  const resource = useQuery('code.getIssue', pullInput(repoId, number));

  if (resource.status === 'loading') return <EntitySkeleton label={t('entity.loading')} />;
  const issue = resource.status === 'ready' ? resource.data : undefined;
  if (!issue)
    return <EntityUnavailable text={t('entity.issueUnavailable', { repo: repoId, number })} />;

  return (
    <BlockCard
      narrow
      className="flex items-start gap-2.5 p-3.5 transition-colors duration-(--duration-fast) hover:border-line-strong hover:bg-raised"
    >
      <span className="relative mt-0.5 shrink-0">
        <CircleDot
          strokeWidth={1.75}
          aria-hidden
          className={issue.state === 'open' ? 'size-4 text-success' : 'size-4 text-ai'}
        />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <Link
          to={`/code/${legacyEntityId(issue.repoId)}/issues?issue=${issue.number}`}
          className="flex min-w-0 items-baseline gap-2 outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-line-strong"
        >
          <span className="truncate text-sm font-medium text-fg">{issue.title}</span>
          <span className="shrink-0 font-mono text-xs text-fg-muted">#{issue.number}</span>
        </Link>
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-fg-muted">
          <BrandIcon brand={issue.source} size={12} label={null} />
          <span>{t(`issue.state.${issue.state}`)}</span>
          {issue.labels.map((label) => (
            <Tag key={label.name} hue={label.hue} size="sm">
              {label.name}
            </Tag>
          ))}
          {issue.commentCount !== 0 ? (
            <span className="ml-auto flex items-center gap-1 tabular">
              <MessageSquare strokeWidth={1.75} className="size-3" aria-hidden />
              {issue.commentCount ?? '—'}
            </span>
          ) : null}
        </div>
      </div>
    </BlockCard>
  );
}
