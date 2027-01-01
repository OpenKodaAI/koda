import { useTranslation } from 'react-i18next';

export interface TaskCountProps {
  count: number;
}

/** "3 tasks" as quiet row meta; nothing when no task uses the item. */
export function TaskCount({ count }: TaskCountProps) {
  const { t } = useTranslation('tasks');
  if (!count) return null;
  return (
    <span className="shrink-0 text-xs text-fg-muted tabular">{t('workflow.tasks', { count })}</span>
  );
}
