import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, ComingSoon, Spinner } from '@/design-system/primitives';
import { toMessageView, useQuery, type OutputOf } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { PAGE_SIZE } from '../model';
import { HistoryFold } from './HistoryFold';
import { TranscriptRows } from './TranscriptRows';

type Session = OutputOf<'sessions.list'>[number];

/** Inheritance follows the rewind point. The last active session may be a different branch. */
function previousSessions(rows: Session[]) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const inherited = new Set<string>();
  let current = rows.find((row) => row.status === 'active');
  while (current && !inherited.has(current.id)) {
    inherited.add(current.id);
    const parent =
      current.seed === 'handoff' ? current.predecessorSessionId : current.parentSessionId;
    current = parent ? byId.get(parent) : undefined;
  }
  return rows.filter(
    (row) => row.status === 'closed' && !inherited.has(row.id) && row.messageCount > 0,
  );
}

export function PreviousSessions({ conversationId }: { conversationId: string }) {
  const { t } = useTranslation('chat');
  const sessions = useQuery('sessions.list', {
    conversationId: conversationId as Session['conversationId'],
  });
  if (sessions.status === 'error')
    return <ComingSoon errorKey={sessions.error?.code} onRetry={sessions.refetch} />;
  return previousSessions(sessions.data ?? []).map((row) => (
    <HistoryFold key={row.id} label={t('transcript.previous', { count: row.messageCount })}>
      <PreviousPage row={row} />
    </HistoryFold>
  ));
}

type SessionRef = Pick<Session, 'conversationId' | 'id'>;

function PreviousPage({ row, before }: { row: SessionRef; before?: number }) {
  const { t } = useTranslation('chat');
  const page = useQuery('messages.list', {
    conversationId: row.conversationId,
    sessionId: row.id,
    limit: PAGE_SIZE,
    ...(before === undefined ? {} : { before }),
  });
  if (page.status === 'error')
    return <ComingSoon errorKey={page.error?.code} onRetry={page.refetch} />;
  if (page.status === 'unavailable') return <ComingSoon />;
  if (!page.data) return <Spinner aria-label={t('transcript.historyLoading')} />;
  return <HistoryPage row={row} page={page.data} />;
}

export function visibleMessages(page: OutputOf<'messages.list'>) {
  return page.items
    .filter((message) => message.status !== 'deleted' && message.status !== 'superseded')
    .map((message) => toMessageView(message, translateMessage));
}

export function HistoryPage({ row, page }: { row: SessionRef; page: OutputOf<'messages.list'> }) {
  const { t } = useTranslation('chat');
  const [more, setMore] = useState(false);
  return (
    <>
      {page.nextCursor !== null ? (
        more ? (
          <PreviousPage row={row} before={page.nextCursor} />
        ) : (
          <Button variant="ghost" size="sm" onClick={() => setMore(true)}>
            {t('transcript.loadEarlier')}
          </Button>
        )
      ) : null}
      <TranscriptRows messages={visibleMessages(page)} expanded />
    </>
  );
}
