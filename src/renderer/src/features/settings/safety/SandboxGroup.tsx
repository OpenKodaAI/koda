import { useTranslation } from 'react-i18next';
import { useQuery } from '@/services';
import { ListSetting } from '../components/ListSetting';
import { SettingGroup } from '../components/SettingGroup';
import { SettingRow } from '../components/SettingRow';
import { useSettingValues } from '../lib/use-setting-values';
import { GroupNotice } from './GroupNotice';
import { SandboxTarget } from './SandboxTarget';

/** `/usr/share`, `C:\Tools` and `\\server\share`: what the registry takes as a full path. */
const ABSOLUTE = /^(\/|[A-Za-z]:[\\/]|\\\\)/;

/** Where commands run, what they may read there, and what no agent may touch (L09 §5.10). */
export function SandboxGroup() {
  const { t } = useTranslation('settings');
  const state = useQuery('guardrails.state', {});
  const settings = useSettingValues();
  return (
    <SettingGroup
      advanced
      id="sandbox"
      attention={state.data?.sandbox.some(
        ({ status }) => status === 'unavailable' || status === 'unsandboxed',
      )}
    >
      <GroupNotice query={state}>
        <SettingRow
          id="sandboxState"
          below={
            <ul aria-label={t('rows.sandboxState.label')} className="flex flex-col gap-4">
              {state.data?.sandbox.map((row) => (
                <SandboxTarget key={row.target} sandbox={row} />
              ))}
            </ul>
          }
        />
      </GroupNotice>
      <GroupNotice query={settings.query}>
        <ListSetting
          id="sandboxReadExtra"
          items={settings.list('guardrails.sandboxReadExtra')}
          max={100}
          placeholder="/usr/share/dictionaries"
          problem={(text) => (ABSOLUTE.test(text) ? undefined : t('safety.sandbox.fullPath'))}
          onSave={(items) =>
            settings.write('sandboxReadExtra', 'guardrails.sandboxReadExtra', items)
          }
        />
        <ListSetting
          id="denylistExtra"
          items={settings.list('guardrails.denylistExtra')}
          max={200}
          placeholder="~/private/**"
          onSave={(items) => settings.write('denylistExtra', 'guardrails.denylistExtra', items)}
        />
      </GroupNotice>
    </SettingGroup>
  );
}
