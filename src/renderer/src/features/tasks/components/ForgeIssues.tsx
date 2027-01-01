import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { usePagedQuery, type InputOf } from '@/services';
import { projectInput } from '@/services/code';
import { ImportRow } from './ImportRow';
import { LoadError } from './LoadError';
import { useImport } from './use-import';

export interface ForgeIssuesProps {
  repoId: string;
  query: string;
  onOpenTask: (taskId: string) => void;
}

/** Open issues of a project. A number that is not loaded can be imported by itself. */
export function ForgeIssues({ repoId, query, onOpenTask }: ForgeIssuesProps) {
  const { t } = useTranslation('tasks');
  const { tasks, busy, run } = useImport();
  const list = usePagedQuery('code.listIssues', { ...projectInput(repoId), state: 'open' });
  const words = query.replace(/^#/, '').toLowerCase();
  const found = list.items.filter(
    (issue) => String(issue.number).startsWith(words) || issue.title.toLowerCase().includes(words),
  );
  const typed = /^\d{1,9}$/.test(words) ? Number(words) : undefined;
  const direct = typed && !found.some((issue) => issue.number === typed) ? typed : undefined;
  const row = (number: number, title: string) => (
    <ImportRow
      key={number}
      issueKey={`#${number}`}
      title={title}
      taskId={tasks[number]}
      busy={busy !== undefined}
      onImport={() =>
        void run(String(number), 'tasks.importIssue', {
          ...projectInput(repoId),
          number,
        } as InputOf<'tasks.importIssue'>)
      }
      onOpenTask={onOpenTask}
    />
  );

  if (list.status === 'error' && list.items.length === 0)
    return <LoadError error={list.error} onRetry={() => void list.refetch()} />;
  return (
    <>
      <ul className="max-h-72 overflow-y-auto" aria-label={t('import.results')}>
        {direct ? row(direct, t('import.byNumber')) : null}
        {found.map((issue) => row(issue.number, issue.title))}
      </ul>
      {list.status === 'ready' && found.length === 0 && !direct ? (
        <p className="text-sm text-fg-muted">{t('import.none')}</p>
      ) : null}
      {list.hasMore ? (
        <Button
          size="xs"
          variant="ghost"
          disabled={list.refetching}
          onClick={() => void list.fetchNext()}
        >
          {t('more.load')}
        </Button>
      ) : null}
    </>
  );
}
