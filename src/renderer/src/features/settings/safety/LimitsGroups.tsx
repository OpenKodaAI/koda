import { useTranslation } from 'react-i18next';
import type { GuardrailLimits } from './types';
import { useCommand, useQuery } from '@/services';
import { NumberSetting } from '../components/NumberSetting';
import { SettingGroup } from '../components/SettingGroup';
import { useSettingsStore } from '../lib/settings-store';
import { useSettingValues } from '../lib/use-setting-values';
import { GroupNotice } from './GroupNotice';

interface Limit {
  id: keyof GuardrailLimits;
  min: number;
  max: number;
  minutes?: boolean;
}

/** L09 §2.5: how long an approval stays open. */
const EXPIRY: Limit[] = [
  { id: 'attendedMinutes', min: 60, max: 10_080, minutes: true },
  { id: 'unattendedMinutes', min: 5, max: 240, minutes: true },
  { id: 'remoteCallMinutes', min: 1, max: 60, minutes: true },
];
/** L09 §2.5: when a run stops by itself. */
const LOOPS: Limit[] = [
  { id: 'unattendedWallMinutes', min: 1, max: 240, minutes: true },
  { id: 'identicalCalls', min: 2, max: 10 },
  { id: 'repeatedCallResults', min: 1, max: 10 },
  { id: 'consecutiveFailures', min: 3, max: 50 },
];

/** How long approvals stay open, and when a run or a chain of tasks stops by itself. */
export function LimitsGroups() {
  const { t } = useTranslation('settings');
  const state = useQuery('guardrails.state', {});
  const set = useCommand('guardrails.setLimits');
  const settings = useSettingValues();
  const markSaved = useSettingsStore((store) => store.markSaved);

  const row = ({ id, min, max, minutes }: Limit) => (
    <NumberSetting
      key={id}
      id={id}
      value={state.data?.limits[id]}
      min={min}
      max={max}
      {...(minutes ? { unit: t('number.minutes') } : {})}
      onSave={async (value) => {
        const saved = (await set.run({ [id]: value })) !== undefined;
        if (saved) markSaved(id);
        return saved;
      }}
    />
  );
  const taskRow = (id: string, key: string, min: number, max: number) => (
    <NumberSetting
      id={id}
      value={settings.number(key)}
      min={min}
      max={max}
      onSave={(value) => settings.write(id, key, value)}
    />
  );

  return (
    <>
      <SettingGroup advanced id="approvalExpiry" description={t('safety.limits.expiryIntro')}>
        <GroupNotice query={state}>{EXPIRY.map(row)}</GroupNotice>
      </SettingGroup>
      <SettingGroup advanced id="runLimits" description={t('safety.limits.runIntro')}>
        <GroupNotice query={state}>{LOOPS.map(row)}</GroupNotice>
        <GroupNotice query={settings.query}>
          {taskRow('maxChainDepth', 'guardrails.tasks.maxChainDepth', 1, 3)}
          {taskRow('maxSystemStarts', 'guardrails.tasks.maxSystemStartsPerRootRun', 0, 20)}
        </GroupNotice>
      </SettingGroup>
    </>
  );
}
