import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, IconButton, Select, toast } from '@/design-system/primitives';
import { storageJobEnd, useCommand, useDataLayer, useQuery } from '@/services';
import { formatBytes } from '@/shared/lib/format';
import { useDates } from '@/shared/preferences';
import { OnComputer } from '../components/OnComputer';
import { SettingGroup } from '../components/SettingGroup';
import { SettingRow } from '../components/SettingRow';
import { SettingSwitch } from '../components/SettingSwitch';
import { ImportReportRow } from '../import-report/ImportReportRow';
import { ImportAgents } from './ImportAgents';
import { useSave } from '../lib/use-save';
import { useSettingsStore } from '../lib/settings-store';

const retention = Array.from({ length: 30 }, (_, i) => ({
  value: String(i + 1),
  label: String(i + 1),
}));

export function useStorageJob(success: string) {
  const { t } = useTranslation('settings');
  const [busy, setBusy] = useState(false);
  const follow = async (jobId: string) => {
    setBusy(true);
    try {
      const end = await storageJobEnd(jobId).catch(() => undefined);
      if (end?.status !== 'done') {
        toast({ title: t('toasts.storageFailed'), tone: 'danger' });
        return false;
      }
      // An export says how many files it left out (L02 §5.10).
      if (end.progress?.phase === 'left_out')
        toast({
          title: success,
          description: t('toasts.leftOut', { count: end.progress.done }),
          tone: 'warning',
        });
      else toast({ title: success, tone: 'success' });
      return true;
    } finally {
      setBusy(false);
    }
  };
  return { busy, follow };
}

export function BackupSettings({ onChange }: { onChange: () => Promise<void> }) {
  const { t } = useTranslation('settings');
  const dates = useDates();
  const local = useDataLayer().target !== 'pwa';
  const { automaticBackups, backupRetention, loaded } = useSettingsStore();
  const save = useSave();
  const backups = useQuery('storage.listBackups', {});
  const start = useCommand('storage.backup');
  const restore = useCommand('storage.restore', { cancelNotice: false });
  const remove = useCommand('storage.deleteBackup');
  const job = useStorageJob(t('toasts.backedUp'));
  const refresh = async () => {
    await Promise.all([backups.refetch(), onChange()]);
  };
  const backUp = async () => {
    const queued = await start.run({});
    if (queued && (await job.follow(queued.jobId))) await refresh();
  };
  const rows = backups.data?.items ?? [];
  const pending = remove.state === 'pending' || restore.state === 'pending';
  return (
    <SettingGroup id="backups">
      <SettingRow id="automaticBackups">
        {loaded && (
          <OnComputer>
            <SettingSwitch
              rowId="automaticBackups"
              checked={automaticBackups}
              onCheckedChange={(value) =>
                save.settings('automaticBackups', { automaticBackups: value })
              }
            />
          </OnComputer>
        )}
      </SettingRow>
      <SettingRow id="backupRetention">
        {loaded && (
          <OnComputer>
            <Select
              variant="plain"
              value={String(backupRetention)}
              options={retention}
              aria-label={t('rows.backupRetention.label')}
              onValueChange={(value) =>
                save.settings('backupRetention', { backupRetention: Number(value) })
              }
            />
          </OnComputer>
        )}
      </SettingRow>
      <SettingRow
        id="backupNow"
        below={
          rows.length ? (
            <ul className="flex flex-col gap-2">
              {rows.map(({ id, createdAt, bytes }) => (
                <li key={id} className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1 text-xs text-fg-secondary">
                    {dates.dateTime(createdAt)} · {formatBytes(bytes)}
                  </span>
                  {local ? (
                    <>
                      <Button
                        size="sm"
                        disabled={pending}
                        onClick={() => void restore.run({ backupId: id, confirm: 'restore' })}
                      >
                        {t('actions.restore')}
                      </Button>
                      <IconButton
                        size="sm"
                        label={t('actions.deleteBackup')}
                        disabled={pending}
                        onClick={async () => {
                          if (await remove.run({ id })) await refresh();
                        }}
                      >
                        <Trash2 strokeWidth={1.75} />
                      </IconButton>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <span className="text-xs text-fg-muted">
              {backups.status === 'ready' ? t('privacyData.noBackups') : t('privacyData.unknown')}
            </span>
          )
        }
      >
        <OnComputer>
          <Button
            size="sm"
            loading={job.busy || start.state === 'pending'}
            onClick={() => void backUp()}
          >
            {t('actions.backup')}
          </Button>
        </OnComputer>
      </SettingRow>
      {local ? (
        <ImportAgents />
      ) : (
        <SettingRow id="addAgents">
          <OnComputer>{null}</OnComputer>
        </SettingRow>
      )}
      <ImportReportRow />
    </SettingGroup>
  );
}
