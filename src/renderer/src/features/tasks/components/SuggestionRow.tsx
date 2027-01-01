import { GitBranch, GitPullRequest } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TaskLinkSuggestion } from '@/domain';
import { Button } from '@/design-system/primitives';
import { onTask } from '../store/task-commands';

export interface SuggestionRowProps {
  taskId: string;
  suggestion: TaskLinkSuggestion;
}

/** A branch or pull request of someone else that names the task (L17 §5.5): the user decides. */
export function SuggestionRow({ taskId, suggestion }: SuggestionRowProps) {
  const { t } = useTranslation('tasks');
  const [busy, setBusy] = useState(false);
  const decide = async (path: 'tasks.acceptLinkSuggestion' | 'tasks.dismissLinkSuggestion') => {
    setBusy(true);
    await onTask(taskId, path, { suggestionId: suggestion.id });
    setBusy(false);
  };
  const Icon = suggestion.kind === 'branch' ? GitBranch : GitPullRequest;
  return (
    <li className="flex min-h-10 items-center gap-2.5 rounded-md px-2 py-1.5">
      <span className="flex size-6 shrink-0 items-center justify-center">
        <Icon strokeWidth={1.75} className="size-4 text-fg-muted" aria-hidden />
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-mono text-xs text-fg">{suggestion.ref}</span>
        <span className="text-xs text-fg-muted">
          {t(`suggestion.${suggestion.kind}.${suggestion.foundIn}`)}
        </span>
      </div>
      <Button size="xs" disabled={busy} onClick={() => void decide('tasks.acceptLinkSuggestion')}>
        {t('suggestion.accept')}
      </Button>
      <Button
        size="xs"
        variant="ghost"
        disabled={busy}
        onClick={() => void decide('tasks.dismissLinkSuggestion')}
      >
        {t('suggestion.dismiss')}
      </Button>
    </li>
  );
}
