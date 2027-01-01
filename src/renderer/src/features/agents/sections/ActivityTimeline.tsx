import {
  Brain,
  CircleAlert,
  ListChecks,
  MessageSquare,
  Repeat,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { AgentActivity } from '@/domain';
import { Button, EmptyState, Skeleton, Timestamp } from '@/design-system/primitives';
import { usePagedQuery, type AgentView } from '@/services';
import { cn } from '@/shared/lib/cn';
import { Retry } from '../common/Retry';
import { useFeedText } from '../lib/feed-text';

const icons: Record<AgentActivity['kind'], { icon: LucideIcon; className: string }> = {
  message: { icon: MessageSquare, className: 'text-fg-secondary' },
  task: { icon: ListChecks, className: 'text-success' },
  routine: { icon: Repeat, className: 'text-info' },
  memory: { icon: Brain, className: 'text-ai' },
  error: { icon: CircleAlert, className: 'text-danger' },
  tool: { icon: Wrench, className: 'text-fg-secondary' },
};

const PAGE = 10;

/** What the agent did, newest first, one page after the other (L10 §5.6.4). */
export function ActivityTimeline({ agentId }: { agentId: AgentView['coreId'] }) {
  const { t } = useTranslation('agents');
  const feed = usePagedQuery('agents.activity', { id: agentId, limit: PAGE });
  const textOf = useFeedText();
  const { items } = feed;
  return (
    <section aria-labelledby="agent-activity" className="flex flex-col gap-3">
      <h3 id="agent-activity" className="text-sm font-medium">
        {t('overview.recent')}
      </h3>
      {feed.status === 'loading' ? <Skeleton lines={3} /> : null}
      {feed.status === 'error' ? <Retry retry={feed.refetch} /> : null}
      {feed.status === 'ready' && items.length === 0 ? (
        <EmptyState
          size="sm"
          className="rounded-lg border border-dashed border-line"
          title={t('overview.noActivity')}
        />
      ) : null}
      {items.length > 0 ? (
        <ol className="relative flex flex-col">
          {items.map((item, index) => {
            const { icon: Icon, className } = icons[item.kind];
            const { text, detail, href } = textOf(item);
            return (
              <li key={item.id} className="relative flex gap-3 pb-4 last:pb-0">
                {index < items.length - 1 ? (
                  <span aria-hidden className="absolute top-7 bottom-0 left-3.5 w-px bg-line" />
                ) : null}
                <span className="relative flex size-7 shrink-0 items-center justify-center rounded-full border border-line bg-surface">
                  <Icon aria-hidden strokeWidth={1.75} className={cn('size-3.5', className)} />
                </span>
                <div className="flex min-w-0 flex-1 items-baseline gap-3 pt-1">
                  <div className="flex min-w-0 flex-1 flex-col text-sm">
                    {href ? (
                      <Link to={href} className="self-start hover:underline">
                        {text}
                      </Link>
                    ) : (
                      <span>{text}</span>
                    )}
                    {detail ? <span className="text-xs text-fg-muted">{detail}</span> : null}
                  </div>
                  <Timestamp date={item.at} className="shrink-0 text-xs" />
                </div>
              </li>
            );
          })}
        </ol>
      ) : null}
      {feed.hasMore ? (
        <Button
          size="sm"
          variant="ghost"
          className="self-start"
          disabled={feed.refetching}
          onClick={() => void feed.fetchNext()}
        >
          {t('common:actions.showMore')}
        </Button>
      ) : null}
    </section>
  );
}
