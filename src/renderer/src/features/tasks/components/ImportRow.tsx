import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';

export interface ImportRowProps {
  issueKey: string;
  title: string;
  /** The task it already is. */
  taskId?: string;
  busy: boolean;
  onImport: () => void;
  onOpenTask: (taskId: string) => void;
}

/** One issue: its key and title as plain text, and Import, or Open when it is a task already. */
export function ImportRow(props: ImportRowProps) {
  const { issueKey, title, taskId, busy, onImport, onOpenTask } = props;
  const { t } = useTranslation('tasks');
  return (
    <li className="flex min-h-9 items-center gap-2 border-b border-line px-1 last:border-0">
      <span className="shrink-0 font-mono text-xs text-fg-muted">{issueKey}</span>
      <span className="min-w-0 flex-1 truncate text-sm text-fg">{title}</span>
      {taskId ? (
        <Button
          size="xs"
          variant="ghost"
          aria-label={t('import.open', { key: issueKey })}
          onClick={() => onOpenTask(taskId)}
        >
          {t('common:actions.open')}
        </Button>
      ) : (
        <Button
          size="xs"
          disabled={busy}
          aria-label={t('import.one', { key: issueKey })}
          onClick={onImport}
        >
          {t('import.action')}
        </Button>
      )}
    </li>
  );
}
