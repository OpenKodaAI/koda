import { Download, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Checkbox, IconButton } from '@/design-system/primitives';
import { useCommand, useDataLayer, useQuery } from '@/services';
import { formatBytes } from '@/shared/lib/format';
import { OnComputer } from '../components/OnComputer';
import { SettingGroup } from '../components/SettingGroup';
import { SettingRow } from '../components/SettingRow';
import { SecurityLogGroup } from '../security-log/SecurityLog';
import { VaultGroup } from '../vault/VaultGroup';
import { AgentMemoryClear } from './AgentMemoryClear';
import { DeleteAllData } from './DeleteAllData';
import { StorageMaintenance } from './StorageMaintenance';
import { StorageRepair } from './StorageRepair';
import { BackupSettings, useStorageJob } from './BackupSettings';
import { Diagnostics } from './privacy/Diagnostics';
import { RemoveKoda } from './privacy/RemoveKoda';

function ImageHosts() {
  const { t } = useTranslation('settings');
  const hosts = useQuery('media.listHosts', {});
  const remove = useCommand('media.removeHost');
  const local = useDataLayer().target !== 'pwa';
  const rows = hosts.data?.items ?? [];
  return (
    <SettingGroup advanced id="imageHosts">
      <SettingRow
        bare
        id="remoteImages"
        below={
          rows.length === 0 ? (
            <span className="text-xs text-fg-muted">
              {hosts.status === 'ready' ? t('privacyData.empty') : t('privacyData.unknown')}
            </span>
          ) : (
            <ul className="flex flex-col gap-1">
              {rows.map(({ host, pathPrefix, source }) => (
                <li key={host} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 font-mono text-xs break-all text-fg-secondary">
                    {host}
                    {pathPrefix}
                  </span>
                  <span className="text-xs text-fg-muted">
                    {source === 'default'
                      ? t('privacyData.defaultHost')
                      : t('privacyData.hostWide')}
                  </span>
                  {local ? (
                    <IconButton
                      size="sm"
                      label={t('actions.removeHost', { host })}
                      disabled={remove.state === 'pending'}
                      onClick={() => void remove.run({ host })}
                    >
                      <X strokeWidth={1.75} />
                    </IconButton>
                  ) : null}
                </li>
              ))}
            </ul>
          )
        }
      />
    </SettingGroup>
  );
}

export function PrivacySection() {
  const { t } = useTranslation('settings');
  const stats = useQuery('app.storageStats', {});
  const [includeWorkspaceFiles, setFiles] = useState(false);
  const exportData = useCommand('storage.export');
  const job = useStorageJob(t('toasts.exported'));
  const local = useDataLayer().target !== 'pwa';
  const startExport = async () => {
    const result = await exportData.run({ destination: { pick: true }, includeWorkspaceFiles });
    if (result) await job.follow(result.jobId);
  };
  return (
    <>
      <Diagnostics />
      <SettingGroup id="storage">
        <SettingRow
          id="dataFolder"
          detail={
            <span className="font-mono wrap-anywhere text-fg-secondary">
              {stats.data?.dataDir ?? t('privacyData.unknown')}
            </span>
          }
        >
          {stats.data ? (
            <span className="text-sm text-fg-secondary tabular">
              {formatBytes(stats.data.totalBytes)}
            </span>
          ) : null}
        </SettingRow>
        <SettingRow
          id="exportData"
          below={
            <>
              <p className="text-xs text-warning">{t('privacy.export_warning')}</p>
              {local ? (
                <Checkbox
                  checked={includeWorkspaceFiles}
                  onCheckedChange={(v) => setFiles(v === true)}
                  label={t('privacyData.includingFiles')}
                />
              ) : null}
            </>
          }
        >
          <OnComputer>
            <Button
              size="sm"
              variant="secondary"
              loading={exportData.state === 'pending' || job.busy}
              icon={<Download strokeWidth={1.75} className="size-4" />}
              onClick={() => void startExport()}
            >
              {t('common:actions.export')}
            </Button>
          </OnComputer>
        </SettingRow>
      </SettingGroup>
      <VaultGroup />
      <ImageHosts />
      <SecurityLogGroup />
      <BackupSettings onChange={stats.refetch} />
      <SettingGroup advanced id="maintenance">
        <StorageMaintenance refresh={stats.refetch} />
        <StorageRepair />
      </SettingGroup>
      <SettingGroup id="danger" tone="danger">
        <SettingRow id="clearMemory">
          <OnComputer>
            <AgentMemoryClear />
          </OnComputer>
        </SettingRow>
        <SettingRow id="deleteAll">
          <OnComputer>
            <DeleteAllData />
          </OnComputer>
        </SettingRow>
        <RemoveKoda />
      </SettingGroup>
    </>
  );
}
