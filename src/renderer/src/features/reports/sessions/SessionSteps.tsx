import { useTranslation } from 'react-i18next';
import { Skeleton } from '@/design-system/primitives';
import { useQuery, type SessionUsageRow } from '@/services';
import { ReportsState } from '../components/ReportsState';
import { UsageNotes } from '../components/UsageNotes';
import { useFormatters } from '../lib/use-formatters';
import { SessionStepList } from './SessionStepList';

export interface SessionStepsProps {
  sessionId: SessionUsageRow['id'];
}

/** The steps the Core kept for a session, and its work outside them as a line of its own. */
export function SessionSteps({ sessionId }: SessionStepsProps) {
  const { t } = useTranslation('reports');
  const f = useFormatters();
  const query = useQuery('reports.sessionSteps', { sessionId });
  if (!query.data)
    return query.status === 'loading' ? <Skeleton lines={5} /> : <ReportsState query={query} />;
  const { steps, overhead } = query.data;
  const sum = (key: 'unpricedRequests' | 'estimatedRequests' | 'cliTurns') =>
    [...steps, overhead].reduce((total, row) => total + row[key], 0);

  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-xs font-medium text-fg-muted">
        {t('sessions.drawer.steps')} · {f.count(steps.length)}
      </h3>
      {steps.length === 0 ? (
        <p className="text-sm text-fg-muted">{t('sessions.drawer.noSteps')}</p>
      ) : (
        <SessionStepList steps={steps} />
      )}
      {overhead.requests > 0 ? (
        <div className="flex items-baseline gap-2 border-t border-line pt-2 text-sm">
          <span className="min-w-0 flex-1 text-fg-secondary">{t('sessions.drawer.overhead')}</span>
          <span className="font-mono text-xs text-fg-secondary tabular">
            {f.tokens(overhead.tokens)}
          </span>
          <span className="min-w-14 text-right font-mono text-xs text-fg tabular">
            {f.usageCost(overhead)}
          </span>
        </div>
      ) : null}
      <UsageNotes
        usage={{
          unpricedRequests: sum('unpricedRequests'),
          estimatedRequests: sum('estimatedRequests'),
          cliTurns: sum('cliTurns'),
        }}
      />
    </section>
  );
}
