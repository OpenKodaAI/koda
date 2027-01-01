import { useTranslation } from 'react-i18next';
import { RuntimeList } from '@/features/providers';
import { useDataLayer, useQuery } from '@/services';
import { NumberSetting } from '../components/NumberSetting';
import { SettingGroup } from '../components/SettingGroup';
import { SettingRow } from '../components/SettingRow';
import { QueryNotice } from '../components/QueryNotice';
import { flattenSettings, writeSettings } from '../lib/core-settings';

const limits = [
  ['maxProcesses', 32, undefined],
  ['idleProcessMinutes', 60, 'minutes'],
  ['turnCapMinutes', 240, 'minutes'],
] as const;
export function LabsSection() {
  const { t } = useTranslation('settings');
  const query = useQuery('settings.all', {});
  const local = useDataLayer().target !== 'pwa';
  const values = query.data && flattenSettings(query.data);
  return (
    <>
      <SettingGroup id="agentRuntimes">
        <SettingRow bare id="agentClis" below={<RuntimeList labs />} />
      </SettingGroup>
      <SettingGroup advanced id="runtimeLimits">
        {query.status !== 'ready' || !values ? (
          <QueryNotice query={query} />
        ) : (
          limits.map(([id, max, unit]) => {
            const value = values[`runtimes.${id}`];
            return (
              <NumberSetting
                key={id}
                id={id}
                value={typeof value === 'number' ? value : undefined}
                min={1}
                max={max}
                unit={unit && t(`number.${unit}`)}
                disabled={!local}
                onSave={(next) =>
                  writeSettings({ [`runtimes.${id}`]: next }).then(
                    () => true,
                    () => false,
                  )
                }
              />
            );
          })
        )}
      </SettingGroup>
    </>
  );
}
