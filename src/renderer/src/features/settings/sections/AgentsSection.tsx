import { useTranslation } from 'react-i18next';
import { SegmentedControl } from '@/design-system/primitives';
import { useDataLayer } from '@/services';
import { ArchivedAgents } from '../agents-settings/ArchivedAgents';
import { LeadRow } from '../agents-settings/LeadRow';
import { NumberSetting } from '../components/NumberSetting';
import { SettingGroup } from '../components/SettingGroup';
import { SettingRow } from '../components/SettingRow';
import { SettingSwitch } from '../components/SettingSwitch';
import { useSettingValues } from '../lib/use-setting-values';
import { GroupNotice } from '../safety/GroupNotice';

const CHANNELS = [
  ['assignmentsPerRequest', 'channels.assignmentsPerRequest', 20],
  ['activePerConversation', 'channels.activePerConversation', 8],
  ['channelMaxDepth', 'channels.maxDepth', 3],
  ['delegatesPerRun', 'channels.delegatesPerRun', 20],
] as const;

/** Settings → Agents (L26 §5.1): the lead, runs, tools, channels and archived agents. */
export function AgentsSection() {
  const { t } = useTranslation('settings');
  const settings = useSettingValues();
  const { query, number, write } = settings;
  /** Policy `L` of L26 §5.1: a paired device may not change it. */
  const local = useDataLayer().target !== 'pwa';
  const resume = settings.values?.['runs.autoResume'];
  const listens = settings.values?.['channels.everyoneListens'];
  const row = (
    id: string,
    key: string,
    [min, max]: readonly [number, number],
    extra: { unit?: string; disabled?: boolean } = {},
  ) => (
    <NumberSetting
      key={id}
      id={id}
      value={number(key)}
      min={min}
      max={max}
      {...extra}
      onSave={(value) => write(id, key, value)}
    />
  );

  return (
    <>
      <SettingGroup untitled id="runs">
        <GroupNotice query={query}>
          <LeadRow leadId={settings.values?.['workspace.leadAgentId']} write={write} />
          <SettingRow id="everyoneListens">
            {typeof listens === 'boolean' ? (
              <SettingSwitch
                rowId="everyoneListens"
                checked={listens}
                onCheckedChange={(next) =>
                  void write('everyoneListens', 'channels.everyoneListens', next)
                }
              />
            ) : (
              <span className="text-xs text-fg-muted">{t('query.unavailable')}</span>
            )}
          </SettingRow>
          {row('globalLimit', 'runs.globalLimit', [1, 32])}
          <SettingRow id="autoResume">
            {resume === 'off' || resume === 'safe' ? (
              <SegmentedControl
                size="sm"
                value={resume}
                onValueChange={(value) => void write('autoResume', 'runs.autoResume', value)}
                aria-label={t('rows.autoResume.label')}
                options={(['safe', 'off'] as const).map((value) => ({
                  value,
                  label: t(`agentSettings.autoResume.${value}`),
                  disabled: !local,
                }))}
              />
            ) : (
              <span className="text-xs text-fg-muted">{t('query.unavailable')}</span>
            )}
          </SettingRow>
        </GroupNotice>
      </SettingGroup>
      <SettingGroup advanced id="agentTools">
        <GroupNotice query={query}>
          {row('deferThresholdTokens', 'tools.deferThresholdTokens', [0, 50_000], {
            unit: t('number.tokens'),
          })}
          {row('trashRetentionDays', 'tools.trashRetentionDays', [1, 30], {
            unit: t('number.days'),
            disabled: !local,
          })}
        </GroupNotice>
      </SettingGroup>
      <SettingGroup advanced id="channelLimits" description={t('agentSettings.channels')}>
        <GroupNotice query={query}>
          {CHANNELS.map(([id, key, max]) => row(id, key, [1, max]))}
        </GroupNotice>
      </SettingGroup>
      <ArchivedAgents />
    </>
  );
}
