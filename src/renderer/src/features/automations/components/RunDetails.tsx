import { MessageSquare } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useHostName } from '@/features/hosts';
import type { CoreAutomationRun } from '@/services';
import { formatCost, formatNumber } from '@/shared/lib/format';
import { useDates } from '@/shared/preferences';
import { useRunSummary } from './use-run-summary';

export interface RunDetailsProps {
  run: CoreAutomationRun;
}

const icon = { strokeWidth: 1.75, className: 'size-3.5' } as const;

/** What a run says when it is open: its text, when and why it started, its cost and its chat. */
export function RunDetails({ run }: RunDetailsProps) {
  const { t, i18n } = useTranslation('automations');
  const dates = useDates();
  const summary = useRunSummary();
  const nameOf = useHostName();
  const { conversationId, sessionId, equivalentUsd, missedCount } = run;
  const started = dates.dateTime(run.startedAt);
  const facts = [
    t(`cause.${run.cause}`),
    t('detail.started', { time: started }),
    ...(run.tokens === null
      ? []
      : [t('detail.tokens', { value: formatNumber(run.tokens, i18n.language) })]),
    ...(run.billedUsd === null && run.status !== 'skipped' ? [t('detail.costUnknown')] : []),
    ...(equivalentUsd === null
      ? []
      : [t('detail.equivalent', { cost: formatCost(equivalentUsd, i18n.language) })]),
    ...(missedCount !== undefined && missedCount > 1
      ? [t('detail.missed', { count: missedCount })]
      : []),
    ...(run.origin === 'host'
      ? [t(run.duplicateOf ? 'detail.alsoOnHost' : 'detail.onHost', { host: nameOf(run.hostId) })]
      : []),
  ];

  return (
    <div className="flex flex-col gap-2 px-2 pt-1 pb-3">
      <div className="rounded-md bg-inset px-3 py-2.5 font-mono text-xs leading-5 whitespace-pre-wrap text-fg-secondary">
        {summary(run)}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
        {facts.map((fact) => (
          <span key={fact}>{fact}</span>
        ))}
        <span className="flex-1" />
        {conversationId ? (
          <Link
            to={`/chat/${conversationId}${sessionId ? `?session=${sessionId}` : ''}`}
            className="inline-flex items-center gap-1 rounded-sm font-medium text-fg-secondary outline-none hover:text-fg focus-visible:outline-2 focus-visible:outline-ring"
          >
            <MessageSquare {...icon} />
            {t('detail.openConversation')}
          </Link>
        ) : null}
      </div>
    </div>
  );
}
