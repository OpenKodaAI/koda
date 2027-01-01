import { NumberKeySetting, type NumberKey } from '../components/NumberKeySetting';
import { QueryNotice } from '../components/QueryNotice';
import { SettingGroup } from '../components/SettingGroup';
import { useSettingValues } from '../lib/use-setting-values';

const ROWS: NumberKey[] = [
  { id: 'maxRetries', key: 'providers.maxRetries', min: 0, max: 8, unit: 'retries' },
  {
    id: 'testTimeoutSeconds',
    key: 'providers.testTimeoutSeconds',
    min: 5,
    max: 60,
    unit: 'seconds',
  },
  { id: 'catalogueRefreshHours', key: 'catalogue.refreshHours', min: 6, max: 168, unit: 'hours' },
];

/** How Koda talks to every provider (L26 §5.1). */
export function ProviderRequests() {
  const settings = useSettingValues();
  return (
    <SettingGroup advanced id="providerNetwork">
      {settings.query.status === 'ready' && settings.values ? (
        ROWS.map((row) => <NumberKeySetting key={row.id} row={row} settings={settings} />)
      ) : (
        <QueryNotice query={settings.query} />
      )}
    </SettingGroup>
  );
}
