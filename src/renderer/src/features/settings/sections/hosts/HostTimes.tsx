import { NumberKeySetting, type NumberKey } from '../../components/NumberKeySetting';
import { QueryNotice } from '../../components/QueryNotice';
import { SettingGroup } from '../../components/SettingGroup';
import { useSettingValues } from '../../lib/use-setting-values';

const ROWS: NumberKey[] = [
  { id: 'maxOfflineHours', key: 'hosts.maxOfflineHours', min: 1, max: 168, unit: 'hours' },
  { id: 'coreIdleExitHours', key: 'hosts.coreIdleExitHours', min: 1, max: 168, unit: 'hours' },
  { id: 'sessionRetentionDays', key: 'hosts.sessionRetentionDays', min: 1, max: 30, unit: 'days' },
  { id: 'watchPollSeconds', key: 'hosts.watchPollSeconds', min: 2, max: 60, unit: 'seconds' },
];

/** What every host does while this computer is away, and how long it keeps things (L26 §5.1). */
export function HostTimes() {
  const settings = useSettingValues();
  return (
    <SettingGroup advanced id="hostTimes">
      {settings.query.status === 'ready' && settings.values ? (
        ROWS.map((row) => <NumberKeySetting key={row.id} row={row} settings={settings} />)
      ) : (
        <QueryNotice query={settings.query} />
      )}
    </SettingGroup>
  );
}
