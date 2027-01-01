import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { usePagedQuery, useQuery } from '@/services';
import { toEntry } from '../lib/inbox-view';
import { useInboxStore } from '../store';

/** The list of the open filter and the unread counts, as the Core has them (L25 §3.1). */
export function useInbox() {
  const filter = useInboxStore((state) => state.filter);
  const showRead = useInboxStore((state) => state.showRead);
  const { language } = useTranslation().i18n;
  const list = usePagedQuery('inbox.list', { filter, showRead });
  const { data } = useQuery('inbox.counts', {});
  const rows = useMemo(
    () => list.items.map(toEntry),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the texts follow the language
    [list.items, language],
  );
  const counts = data && {
    all: data.all,
    'needs-you': data.needsYou,
    mentions: data.mentions,
    finished: data.finished,
    failed: data.failed,
  };
  return { list, rows, counts };
}
