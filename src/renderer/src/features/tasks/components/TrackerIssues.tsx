import { useDeferredValue } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, type InputOf } from '@/services';
import { ImportRow } from './ImportRow';
import { LoadError } from './LoadError';
import { useImport } from './use-import';
import { useSettled } from './use-settled';

export interface TrackerIssuesProps {
  source: 'linear' | 'jira';
  accountId: string;
  query: string;
  onOpenTask: (taskId: string) => void;
}

type Search = InputOf<'tasks.searchExternal'>;

/** Issues of Linear or Jira that match a key, an address or words. */
export function TrackerIssues({ source, accountId, query, onOpenTask }: TrackerIssuesProps) {
  const { t } = useTranslation('tasks');
  const { tasks, busy, run } = useImport();
  const asked = useSettled(useDeferredValue(query));
  const account = accountId as Search['accountId'];
  const result = useQuery(
    'tasks.searchExternal',
    { source, accountId: account, query: asked.slice(0, 200) },
    { enabled: asked !== '' },
  );
  if (asked === '') return <p className="text-sm text-fg-muted">{t('import.typeFirst')}</p>;
  if (result.status === 'error')
    return <LoadError error={result.error} onRetry={() => void result.refetch()} />;
  const issues = result.data;
  if (!issues) return <p className="text-sm text-fg-muted">{t('import.searching')}</p>;
  if (issues.length === 0) return <p className="text-sm text-fg-muted">{t('import.none')}</p>;
  return (
    <ul className="max-h-72 overflow-y-auto" aria-label={t('import.results')}>
      {issues.map((issue) => (
        <ImportRow
          key={issue.ref}
          issueKey={issue.key}
          title={issue.title}
          taskId={tasks[issue.ref] ?? issue.imported ?? undefined}
          busy={busy !== undefined}
          onImport={() =>
            void run(issue.ref, 'tasks.importExternal', {
              source,
              accountId: account,
              ref: issue.ref,
            })
          }
          onOpenTask={onOpenTask}
        />
      ))}
    </ul>
  );
}
