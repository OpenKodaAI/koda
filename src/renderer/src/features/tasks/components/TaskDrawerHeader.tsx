import { Link2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { DrawerClose, IconButton, toast, Tooltip } from '@/design-system/primitives';
import type { TaskView } from '@/services';
import { TaskCardMenu } from './TaskCardMenu';
import { SourceGlyph } from './SourceGlyph';
import { SyncChip } from './sync/SyncChip';

export interface TaskDrawerHeaderProps {
  task: TaskView;
}

/** Key, source, copy link, `⋯` and close. */
export function TaskDrawerHeader({ task }: TaskDrawerHeaderProps) {
  const { t } = useTranslation('tasks');
  const source = task.source;

  const copyLink = () => {
    void navigator.clipboard?.writeText(`${location.origin}${location.pathname}#/tasks/${task.id}`);
    toast({ title: t('toast.linkCopied', { key: task.key }), tone: 'success' });
  };

  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line pr-2 pl-4">
      <Tooltip content={t('source.from', { source: t(`source.${source}`) })}>
        <span className="inline-flex">
          <SourceGlyph source={source} />
        </span>
      </Tooltip>
      <span className="font-mono text-xs text-fg-secondary">{task.key}</span>
      {task.external ? <SyncChip external={task.external} source={t(`source.${source}`)} /> : null}
      <span className="flex-1" />
      <IconButton label={t('actions.copyLink')} size="sm" onClick={copyLink}>
        <Link2 strokeWidth={1.75} />
      </IconButton>
      <TaskCardMenu task={task} />
      <DrawerClose asChild>
        <IconButton label={t('common:actions.close')} size="sm">
          <X strokeWidth={1.75} />
        </IconButton>
      </DrawerClose>
    </header>
  );
}
