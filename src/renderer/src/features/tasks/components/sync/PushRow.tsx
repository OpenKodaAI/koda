import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { TaskPush } from '@/domain';
import { Button, Textarea, Timestamp } from '@/design-system/primitives';
import { translateMessage } from '@/shared/i18n/translate-message';
import { onTask } from '../../store/task-commands';
import { isText } from './use-push-value';

export interface PushRowProps {
  taskId: string;
  push: TaskPush;
  value: string;
  source: string;
  /** A command for all of them is on its way. */
  held: boolean;
}

type PushIds = [string];

/** One value that has not reached the tracker: what it is, why it waits and what to do with it. */
export function PushRow({ taskId, push, value, source, held }: PushRowProps) {
  const { t } = useTranslation('tasks');
  const [draft, setDraft] = useState<string | null>(null);
  const [settling, setBusy] = useState(false);
  const busy = settling || held;
  const outboxIds = [push.id] as PushIds as never;

  const settle = async (action: 'push' | 'discard', edited?: string) => {
    setBusy(true);
    const done = await onTask(taskId, 'tasks.resolvePush', {
      outboxIds,
      action,
      ...(edited === undefined ? {} : { edited: { field: push.field, value: edited } }),
    });
    setBusy(false);
    // Refused: the wording stays in the field.
    if (done) setDraft(null);
  };
  const keep = async (side: 'koda' | 'upstream') => {
    if (push.field === 'comment') return;
    setBusy(true);
    await onTask(taskId, 'tasks.resolveConflict', { field: push.field, keep: side });
    setBusy(false);
  };

  const waits = push.state === 'awaiting-user';
  return (
    <li className="flex flex-col gap-1.5 rounded-lg border border-line bg-surface p-2.5">
      <div className="flex items-baseline gap-2 text-xs">
        <span className="font-medium text-fg">{t(`sync.field.${push.field}`)}</span>
        <span className="text-fg-muted">
          {/* A value that the tracker refuses is no conflict of two changes. */}
          {t(
            `sync.push.${push.state === 'conflict' && push.errorCode ? 'refused' : push.state}`,
          )} · <Timestamp date={push.since} />
        </span>
      </div>
      {push.reason ? (
        <p className="text-xs text-fg-secondary">{t(`sync.reason.${push.reason}`, { source })}</p>
      ) : null}
      {push.errorCode ? (
        <p className="text-xs text-danger">{translateMessage({ key: push.errorCode })}</p>
      ) : null}
      {push.errorCode === 'tasks.no_transition' ? (
        <Button asChild size="xs" variant="ghost" className="self-start">
          <Link to="/settings/tasks">{t('sync.matchStates')}</Link>
        </Button>
      ) : null}
      {push.sources?.length ? (
        <div className="text-xs text-fg-muted">
          {t('sync.sources')}
          <ul className="list-disc pl-4 break-all">
            {push.sources.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {draft === null ? (
        <p className="max-h-48 overflow-y-auto rounded-md bg-inset px-2 py-1.5 text-xs break-words whitespace-pre-wrap text-fg">
          {value}
        </p>
      ) : (
        <Textarea
          autoFocus
          value={draft}
          readOnly={busy}
          onChange={(event) => setDraft(event.target.value)}
          aria-label={t(`sync.field.${push.field}`)}
          autoGrow
          minRows={2}
          maxRows={12}
        />
      )}
      {waits ? (
        <div className="flex flex-wrap gap-1.5">
          {draft === null ? (
            <>
              <Button size="xs" disabled={busy} onClick={() => void settle('push')}>
                {push.errorCode ? t('common:actions.retry') : t('common:actions.send')}
              </Button>
              {isText(push.field) ? (
                <Button size="xs" variant="ghost" onClick={() => setDraft(push.value)}>
                  {t('sync.editAndSend')}
                </Button>
              ) : null}
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => void settle('discard')}
              >
                {t('common:actions.discard')}
              </Button>
            </>
          ) : (
            <>
              <Button
                size="xs"
                variant="primary"
                disabled={busy || !draft.trim()}
                onClick={() => void settle('push', draft)}
              >
                {t('common:actions.send')}
              </Button>
              <Button size="xs" variant="ghost" onClick={() => setDraft(null)}>
                {t('common:actions.cancel')}
              </Button>
            </>
          )}
        </div>
      ) : null}
      {push.state === 'conflict' ? (
        <div className="flex flex-wrap gap-1.5">
          <Button size="xs" disabled={busy} onClick={() => void keep('koda')}>
            {t('sync.pushMine')}
          </Button>
          <Button size="xs" variant="ghost" disabled={busy} onClick={() => void keep('upstream')}>
            {t('sync.keepTheirs')}
          </Button>
        </div>
      ) : null}
    </li>
  );
}
