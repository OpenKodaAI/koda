import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog, Switch } from '@/design-system/primitives';
import { useCommand, useDataLayer } from '@/services';
import type { SourceLink } from './source-draft';
import { SERVICE } from './use-trackers';

type Ask = 'twoWay' | 'text' | 'off';

export interface WriteBackProps {
  link: SourceLink;
  /** Who writes there, as the tracker names them. */
  account: string;
  /** No key: Koda cannot write to this account. */
  readOnly: boolean;
}

/**
 * What Koda may change in the tracker. Each switch acts at once; one that widens a risk states it
 * first (L17 §5.10.5), and all but the assignment belong to the desktop app.
 */
export function WriteBack({ link, account, readOnly }: WriteBackProps) {
  const { t } = useTranslation('settings');
  const local = useDataLayer().target !== 'pwa';
  const twoWay = useCommand('taskSources.setTwoWay');
  const update = useCommand('taskSources.update');
  const [asked, setAsked] = useState<Ask>();
  // The text of the question stays while its dialog closes.
  const [shown, setShown] = useState<Ask>('twoWay');
  const { id, scopeName: name } = link;
  const busy = twoWay.state === 'pending' || update.state === 'pending';
  const params = { name, account, service: SERVICE[link.source], count: link.pendingPushes };

  const ask = (next: Ask) => {
    setShown(next);
    setAsked(next);
  };
  const confirm = async () => {
    await twoWay.run(
      shown === 'off'
        ? { id, enabled: false }
        : {
            id,
            enabled: shown === 'twoWay' ? true : link.twoWay,
            ...(shown === 'text' ? { pushAgentText: true } : {}),
            acknowledge: true,
          },
    );
  };
  const waiting = link.pendingPushes + link.conflicts > 0;

  const rows = [
    {
      key: 'twoWay' as const,
      checked: link.twoWay,
      disabled: !local || (readOnly && !link.twoWay),
      onChange: (on: boolean) => {
        if (on) ask('twoWay');
        else if (waiting) ask('off');
        else void twoWay.run({ id, enabled: false });
      },
    },
    {
      key: 'comments' as const,
      checked: link.pushAgentComments,
      disabled: !local || !link.twoWay,
      onChange: (on: boolean) =>
        void twoWay.run({ id, enabled: link.twoWay, pushAgentComments: on }),
    },
    {
      key: 'text' as const,
      checked: link.pushAgentText,
      disabled: !local || (!link.twoWay && !link.pushAgentText),
      onChange: (on: boolean) => {
        if (on) ask('text');
        else void twoWay.run({ id, enabled: link.twoWay, pushAgentText: false });
      },
    },
    {
      key: 'assign' as const,
      checked: link.assignUpstream,
      disabled: false,
      onChange: (on: boolean) => void update.run({ id, patch: { assignUpstream: on } }),
    },
  ];

  return (
    <section
      className="flex flex-col gap-3 border-t border-line pt-5"
      aria-label={t('taskSources.write.title')}
    >
      <h3 className="text-sm font-medium text-fg-secondary">{t('taskSources.write.title')}</h3>
      {local ? null : <p className="text-xs text-fg-muted">{t('taskSources.write.desktopOnly')}</p>}
      {rows.map((row) => (
        <div key={row.key} className="flex items-start gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <label htmlFor={`${id}-${row.key}`} className="text-sm text-fg">
              {t(`taskSources.write.${row.key}`)}
            </label>
            <p id={`${id}-${row.key}-hint`} className="text-xs text-fg-muted">
              {t(`taskSources.write.${row.key}Hint`, params)}
            </p>
          </div>
          <Switch
            id={`${id}-${row.key}`}
            aria-describedby={`${id}-${row.key}-hint`}
            checked={row.checked}
            disabled={row.disabled || busy}
            onCheckedChange={row.onChange}
          />
        </div>
      ))}
      <ConfirmDialog
        open={asked !== undefined}
        onOpenChange={(open) => (open ? undefined : setAsked(undefined))}
        title={t(`taskSources.risk.${shown}Title`, params)}
        description={t(`taskSources.risk.${shown}`, {
          ...params,
          count: link.pendingPushes + link.conflicts,
        })}
        confirmLabel={t(`taskSources.risk.${shown}Confirm`)}
        cancelLabel={t('common:actions.cancel')}
        onConfirm={confirm}
      />
    </section>
  );
}
