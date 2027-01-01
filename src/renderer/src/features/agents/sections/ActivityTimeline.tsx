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

const icons: Record<AgentActivity['kind'], LucideIcon> = {
  message: MessageSquare,
  task: ListChecks,
  routine: Repeat,
  memory: Brain,
  error: CircleAlert,
  tool: Wrench,
};

const PAGE = 10;

/** What the agent did, newest first, one page after the other (L10 §5.6.4). */
export function ActivityTimeline({ agentId }: { agentId: AgentView['coreId'] }) {
  const { t } = useTranslation('agents');
  const feed = usePagedQuery('agents.activity', { id: agentId, limit: PAGE });
  const textOf = useFeedText();
  const { items } = feed;
  return (
    <section aria-labelledby="agent-activity" className="mt-8 flex flex-col gap-2">
      <h3 id="agent-activity" className="text-sm text-fg-muted">
        {t('overview.recent')}
      </h3>
      {feed.status === 'loading' ? <Skeleton lines={3} /> : null}
      {feed.status === 'error' ? <Retry retry={feed.refetch} /> : null}
      {feed.status === 'ready' && items.length === 0 ? (
        <EmptyState size="sm" className="rounded-lg" title={t('overview.noActivity')} />
      ) : null}
      {items.length > 0 ? (
        <ol className="flex flex-col">
          {items.map((item) => {
            const Icon = icons[item.kind];
            const { text, detail, href } = textOf(item);
            return (
              <li key={item.id} className="flex min-h-12 items-center gap-3.5 py-1.5">
                <Icon
                  aria-hidden
                  strokeWidth={1.75}
                  className={cn(
                    'size-4.5 shrink-0',
                    item.kind === 'error' ? 'text-danger' : 'text-fg-muted',
                  )}
                />
                <div className="flex min-w-0 flex-1 flex-col">
                  {href ? (
                    <Link
                      to={href}
                      className="max-w-full self-start truncate text-base hover:underline hover:underline-offset-4"
                    >
                      {text}
                    </Link>
                  ) : (
                    <span className="truncate text-base">{text}</span>
                  )}
                  {detail ? <span className="truncate text-sm text-fg-muted">{detail}</span> : null}
                </div>
                <Timestamp date={item.at} className="shrink-0 text-sm" />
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
