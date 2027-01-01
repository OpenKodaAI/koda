import { MessageSquare } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { legacyEntityId } from '@/services';
import type { IssueView } from '@/services/code';
import { BrandIcon } from '@/design-system/brands';
import { AgentAvatar } from '@/design-system/mascots';
import { Timestamp, Tooltip } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { useAgents } from '../hooks/use-agents';
import { LabelTag } from '../shared/LabelTag';

export interface IssueRowProps {
  issue: Omit<IssueView, 'comments'>;
  assigneeId?: string;
  selected: boolean;
  onOpen: () => void;
}

/** Source glyph, number, title, labels, assignee, comments and age. */
export function IssueRow({ issue, assigneeId, selected, onOpen }: IssueRowProps) {
  const { t } = useTranslation('code');
  const { byId } = useAgents();
  const assignee = assigneeId ? byId.get(legacyEntityId(assigneeId)) : undefined;
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-current={selected || undefined}
      className={cn(
        'flex w-full items-center gap-3 border-b border-line px-6 py-2.5 text-left transition-colors duration-(--duration-fast) hover:bg-hover max-md:px-4',
        selected && 'bg-selected',
      )}
    >
      <Tooltip content={t(`issues.source.${issue.source}`)}>
        <span className="flex shrink-0 text-fg-muted">
          <BrandIcon brand={issue.source} size={15} label={t(`issues.source.${issue.source}`)} />
        </span>
      </Tooltip>
      <span className="hidden w-12 shrink-0 font-mono text-xs text-fg-muted tabular @3xl/code:inline">
        #{issue.number}
      </span>
      <span className="flex min-w-0 flex-col">
        <span
          className={cn(
            'min-w-0 truncate text-sm',
            issue.state === 'closed' ? 'text-fg-muted line-through' : 'text-fg',
          )}
        >
          {issue.title}
        </span>
        <span className="font-mono text-xs text-fg-muted tabular @3xl/code:hidden">
          #{issue.number}
        </span>
      </span>
      <span className="hidden min-w-0 shrink items-center gap-2.5 overflow-hidden @3xl/code:flex">
        {issue.labels.map((label) => (
          <LabelTag key={label.name} name={label.name} hue={label.hue} />
        ))}
      </span>
      <span className="flex-1" />
      <span className="flex shrink-0 items-center gap-3 text-xs text-fg-muted">
        <span className="flex size-6 items-center justify-center">
          {assignee ? (
            <AgentAvatar
              agent={assignee}
              size="sm"
              showStatus={false}
              animated={false}
              label={t('issues.assignedTo', { name: assignee.name })}
            />
          ) : null}
        </span>
        <span className="inline-flex w-8 items-center gap-1 tabular">
          {issue.commentCount !== 0 ? (
            <>
              <MessageSquare aria-hidden strokeWidth={1.75} className="size-3.5" />
              {issue.commentCount ?? '—'}
            </>
          ) : null}
        </span>
        <Timestamp date={issue.createdAt} className="min-w-16 text-right tabular" />
      </span>
    </button>
  );
}
