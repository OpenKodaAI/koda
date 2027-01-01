import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, Timestamp } from '@/design-system/primitives';
import { useDataLayer, usePagedQuery } from '@/services';
import { ExportLog } from '../components/ExportLog';
import { SettingGroup } from '../components/SettingGroup';
import { SettingRow } from '../components/SettingRow';
import { useDialogTrigger } from '../lib/use-dialog-trigger';
import { GroupNotice } from '../safety/GroupNotice';
import { securityCsv, type SecurityPage } from './security-csv';
import { useRowText } from './use-row-text';

/** Settings → Privacy & data: what happened to keys, trust, devices and hosts (L03 §5.12). */
export function SecurityLogGroup() {
  const { t } = useTranslation('settings');
  const local = useDataLayer().target !== 'pwa';
  const [open, setOpen] = useState(false);
  const button = useDialogTrigger(open);
  if (!local) return null;
  return (
    <SettingGroup untitled id="securityLog">
      <SettingRow id="securityLog">
        <Button ref={button} size="sm" variant="secondary" onClick={() => setOpen(true)}>
          {t('actions.open')}
        </Button>
      </SettingRow>
      {open ? <SecurityLogDialog onClose={() => setOpen(false)} /> : null}
    </SettingGroup>
  );
}

/** The newest first: what happened, who did it and to what. Read only. */
function SecurityLogDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('settings');
  const log = usePagedQuery('audit.list', {});
  const textOf = useRowText();
  return (
    <Dialog
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      size="lg"
      title={t('rows.securityLog.label')}
      closeLabel={t('common:actions.close')}
      footer={
        log.items.length > 0 ? (
          <ExportLog
            path="audit.list"
            file="koda-security-log.csv"
            table={(read) => securityCsv(read as (cursor?: string) => Promise<SecurityPage>)}
          />
        ) : undefined
      }
    >
      <GroupNotice query={log}>
        {log.items.length === 0 ? (
          <p className="text-sm text-fg-muted">{t('securityLog.empty')}</p>
        ) : (
          <ul
            aria-label={t('rows.securityLog.label')}
            className="flex flex-col divide-y divide-line"
          >
            {log.items.map((row) => {
              const { title, facts } = textOf(row);
              return (
                <li key={row.id} className="flex flex-col gap-0.5 py-2">
                  <div className="flex items-baseline gap-2 text-sm text-fg">
                    <span className="min-w-0 flex-1">{title}</span>
                    <Timestamp date={row.at} className="text-xs" />
                  </div>
                  <p className="text-xs wrap-anywhere text-fg-muted">{facts.join(' · ')}</p>
                </li>
              );
            })}
          </ul>
        )}
        {log.hasMore ? (
          <Button size="sm" variant="ghost" onClick={() => void log.fetchNext()}>
            {t('safety.more')}
          </Button>
        ) : null}
      </GroupNotice>
    </Dialog>
  );
}
