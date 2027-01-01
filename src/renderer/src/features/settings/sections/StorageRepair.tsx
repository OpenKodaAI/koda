import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { useCommand, type InputOf } from '@/services';
import { OnComputer } from '../components/OnComputer';
import { SettingRow } from '../components/SettingRow';
import { useStorageJob } from './BackupSettings';

/** What Koda works out from other data, so it can be built again from it (L02 §2.4). */
const DERIVED: InputOf<'storage.rebuildProjections'>['which'] = [
  'messages',
  'inbox',
  'usage',
  'development',
  'agent-storage',
  'fts',
  'vectors',
];

/** Looks for damage in the database, and builds again what is only worked out (L02 §5.9, §9). */
export function StorageRepair() {
  const { t } = useTranslation('settings');
  const check = useCommand('storage.checkIntegrity');
  const rebuild = useCommand('storage.rebuildProjections');
  const checked = useStorageJob(t('maintenance.checked'));
  const rebuilt = useStorageJob(t('maintenance.rebuilt'));
  const [failed, setFailed] = useState<'check' | 'rebuild'>();
  const busy =
    checked.busy || rebuilt.busy || check.state === 'pending' || rebuild.state === 'pending';

  async function run(what: 'check' | 'rebuild') {
    setFailed(undefined);
    const job =
      what === 'check' ? await check.run({ full: true }) : await rebuild.run({ which: DERIVED });
    const { follow } = what === 'check' ? checked : rebuilt;
    if (!job || !(await follow(job.jobId))) setFailed(what);
  }
  const alert = (what: 'check' | 'rebuild') =>
    failed === what && (
      <p role="alert" className="text-xs text-danger">
        {t(`maintenance.${what}Failed`)}
      </p>
    );

  return (
    <>
      <SettingRow id="checkData" below={alert('check')}>
        <OnComputer>
          <Button disabled={busy} loading={checked.busy} onClick={() => void run('check')}>
            {t('maintenance.check')}
          </Button>
        </OnComputer>
      </SettingRow>
      <SettingRow id="rebuildLists" below={alert('rebuild')}>
        <OnComputer>
          <Button disabled={busy} loading={rebuilt.busy} onClick={() => void run('rebuild')}>
            {t('maintenance.rebuild')}
          </Button>
        </OnComputer>
      </SettingRow>
    </>
  );
}
