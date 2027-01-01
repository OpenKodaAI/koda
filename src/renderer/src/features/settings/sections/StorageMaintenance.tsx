import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, ConfirmDialog } from '@/design-system/primitives';
import { useCommand, useQuery } from '@/services';
import { formatBytes } from '@/shared/lib/format';
import { QueryNotice } from '../components/QueryNotice';
import { SettingRow } from '../components/SettingRow';
import { useDialogTrigger } from '../lib/use-dialog-trigger';
import { useStorageJob } from './BackupSettings';
import { DataLimits } from './privacy/DataLimits';

export function StorageMaintenance({ refresh }: { refresh: () => Promise<void> }) {
  const { t } = useTranslation('settings');
  const stats = useQuery('storage.stats', {});
  const recount = useCommand('storage.recount');
  const clear = useCommand('storage.clearCache');
  const job = useStorageJob(t('maintenance.recounted'));
  const [failed, setFailed] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const trigger = useDialogTrigger(confirm);
  const [freed, setFreed] = useState<number>();
  const busy = job.busy || recount.state === 'pending' || clear.state === 'pending';
  const reload = () => Promise.all([refresh(), stats.refetch()]);
  async function measure() {
    setFailed(false);
    const result = await recount.run({});
    if (!result || !(await job.follow(result.jobId))) setFailed(true);
    else await reload();
  }
  async function remove() {
    setFreed(undefined);
    const result = await clear.run({});
    if (result) {
      setFreed(result.freedBytes);
      await reload();
    }
  }
  return (
    <>
      <SettingRow
        id="recountStorage"
        below={
          failed && (
            <p role="alert" className="text-xs text-danger">
              {t('maintenance.failed')}
            </p>
          )
        }
      >
        <Button disabled={busy} onClick={() => void measure()}>
          {t('maintenance.recount')}
        </Button>
      </SettingRow>
      <SettingRow
        id="clearCache"
        below={
          <>
            {stats.status === 'ready' && stats.data ? (
              <span className="text-xs text-fg-muted">
                {t('maintenance.total', { size: formatBytes(stats.data.cacheBytes) })}
              </span>
            ) : (
              <QueryNotice query={stats} />
            )}
            {freed !== undefined && (
              <p role="status" className="text-xs text-fg-secondary">
                {t('maintenance.freed', { size: formatBytes(freed) })}
              </p>
            )}
            {clear.state === 'error' && (
              <p role="alert" className="text-xs text-danger">
                {t('maintenance.cacheFailed')}
              </p>
            )}
          </>
        }
      >
        <Button ref={trigger} disabled={busy} onClick={() => setConfirm(true)}>
          {t('maintenance.clear')}
        </Button>
        <ConfirmDialog
          open={confirm}
          onOpenChange={setConfirm}
          title={t('maintenance.ask')}
          description={t('maintenance.what')}
          confirmLabel={t('maintenance.confirm')}
          cancelLabel={t('common:actions.cancel')}
          onConfirm={remove}
        />
      </SettingRow>
      <DataLimits />
    </>
  );
}
