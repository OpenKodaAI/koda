import { ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Agent } from '@/domain';
import { Button, ConfirmDialog } from '@/design-system/primitives';
import { isOpenableExternalUrl, type TaskView } from '@/services';
import { onTask } from '../../store/task-commands';
import { useStates } from '../../store/use-team-workflow';
import { SourceGlyph } from '../SourceGlyph';
import { DrawerSection } from '../DrawerSection';
import { PushRow } from './PushRow';
import { usePushValue } from './use-push-value';

export interface SyncSectionProps {
  task: TaskView;
  agents: Map<string, Agent>;
}

/** The issue behind the task: its key, whether both sides agree, and what waits to be sent. */
export function SyncSection({ task, agents }: SyncSectionProps) {
  const { t } = useTranslation('tasks');
  const [unlinking, setUnlinking] = useState(false);
  const [busy, setBusy] = useState(false);
  const valueOf = usePushValue(useStates(), agents);
  const { external } = task;
  if (!external) return null;
  const source = t(`source.${task.source}`);
  const pushes = task.pushes ?? [];
  const held = pushes.filter((push) => push.state === 'awaiting-user');
  const all = async (action: 'push' | 'discard') => {
    setBusy(true);
    await onTask(task.id, 'tasks.resolvePush', { action });
    setBusy(false);
  };

  return (
    <DrawerSection
      title={source}
      actions={
        <Button size="xs" variant="ghost" onClick={() => setUnlinking(true)}>
          {t('sync.unlink')}
        </Button>
      }
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="inline-flex items-center gap-1.5 font-mono text-xs">
          <SourceGlyph source={task.source} />
          {isOpenableExternalUrl(external.url, 'link') ? (
            <a
              href={external.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-xs text-info outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            >
              {external.key}
              <ExternalLink strokeWidth={1.75} className="size-3" aria-hidden />
            </a>
          ) : (
            external.key
          )}
        </span>
        {external.assignee ? (
          <span className="text-xs text-fg-muted">
            {t('sync.assignedTo', { name: external.assignee, source })}
          </span>
        ) : null}
      </div>
      {external.sync === 'disconnected' ? (
        <p className="text-xs text-fg-secondary">{t('sync.disconnected', { source })}</p>
      ) : null}
      {pushes.length > 0 ? (
        <>
          <ul className="flex flex-col gap-2" aria-label={t('sync.waiting', { source })}>
            {pushes.map((push) => (
              <PushRow
                key={push.id}
                taskId={task.id}
                push={push}
                value={valueOf(push)}
                source={source}
                held={busy}
              />
            ))}
          </ul>
          {held.length > 1 ? (
            <div className="flex gap-1.5">
              <Button size="xs" disabled={busy} onClick={() => void all('push')}>
                {t('sync.sendAll', { count: held.length })}
              </Button>
              <Button size="xs" variant="ghost" disabled={busy} onClick={() => void all('discard')}>
                {t('sync.discardAll')}
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
      <ConfirmDialog
        open={unlinking}
        onOpenChange={setUnlinking}
        title={t('sync.unlinkTitle', { key: external.key })}
        description={t('sync.unlinkHint', { source })}
        confirmLabel={t('sync.unlink')}
        cancelLabel={t('common:actions.cancel')}
        onConfirm={async () => {
          await onTask(task.id, 'tasks.unlinkExternal', {});
        }}
      />
    </DrawerSection>
  );
}
