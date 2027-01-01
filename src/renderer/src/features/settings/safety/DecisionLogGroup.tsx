import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/design-system/primitives';
import { NumberSetting } from '../components/NumberSetting';
import { SettingGroup } from '../components/SettingGroup';
import { SettingRow } from '../components/SettingRow';
import { useSettingValues } from '../lib/use-setting-values';
import { DecisionLogDialog } from './DecisionLogDialog';
import { GroupNotice } from './GroupNotice';

const KEY = 'guardrails.auditRetentionDays';

/** What Koda decided about each action, and how long it keeps that (L09 §5.17). */
export function DecisionLogGroup() {
  const { t } = useTranslation('settings');
  const settings = useSettingValues();
  const [open, setOpen] = useState(false);
  return (
    <SettingGroup untitled id="decisionLog">
      <SettingRow id="decisionLog">
        <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
          {t('actions.open')}
        </Button>
      </SettingRow>
      <GroupNotice query={settings.query}>
        <NumberSetting
          id="auditRetentionDays"
          value={settings.number(KEY)}
          min={7}
          max={3_650}
          unit={t('number.days')}
          onSave={(value) => settings.write('auditRetentionDays', KEY, value)}
        />
      </GroupNotice>
      {open ? <DecisionLogDialog onClose={() => setOpen(false)} /> : null}
    </SettingGroup>
  );
}
