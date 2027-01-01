import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import type { StateList } from '../store/use-board-tasks';

type EndState = Pick<StateList, 'hasMore' | 'fetchNext' | 'refetch'> & {
  fetching?: boolean;
  refetching?: boolean;
  error?: StateList['error'];
};

export interface ListEndProps {
  lists: EndState[];
}

/**
 * The end of a list that has more: it loads the next page when it scrolls into view, and stays a
 * button for the keyboard and for a page that failed.
 */
export function ListEnd({ lists }: ListEndProps) {
  const { t } = useTranslation('tasks');
  const row = useRef<HTMLDivElement>(null);
  const failed = lists.filter((list) => list.error !== undefined);
  const more = lists.filter((list) => list.hasMore);
  const busy = more.some((list) => list.fetching || list.refetching);
  const load = () => {
    failed.filter((list) => !list.hasMore).forEach((list) => void list.refetch());
    more.forEach((list) => void list.fetchNext());
  };
  const latest = useRef(load);
  useEffect(() => {
    latest.current = load;
  });
  const automatic = more.length > 0 && failed.length === 0 && !busy;
  useEffect(() => {
    const target = row.current;
    if (!automatic || !target || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) latest.current();
      },
      { rootMargin: '600px' },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [automatic]);
  if (more.length === 0 && failed.length === 0) return null;
  return (
    <div ref={row} className="flex shrink-0 flex-col items-center gap-1 py-1">
      {failed.length > 0 ? (
        <p role="alert" className="text-xs text-fg-muted">
          {t('more.failed')}
        </p>
      ) : null}
      <Button size="xs" variant="ghost" disabled={busy} onClick={load}>
        {failed.length > 0 ? t('common:actions.retry') : t('more.load')}
      </Button>
    </div>
  );
}
