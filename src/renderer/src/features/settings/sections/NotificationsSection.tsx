import { AppWindow, Moon, Volume2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Preferences } from '@/domain';
import { useQuery } from '@/services';
import { usePreferences } from '@/shared/preferences';
import { SettingGroup } from '../components/SettingGroup';
import { SettingRow } from '../components/SettingRow';
import { SettingSwitch } from '../components/SettingSwitch';
import { playChime } from '../lib/chime';
import { useSettingsStore } from '../lib/settings-store';
import { useSave } from '../lib/use-save';
import { notificationIcons } from '../notifications/icons';
import { QuietHours } from '../notifications/QuietHours';
import {
  TestMenu,
  useNotificationPreview,
  type NotificationEvent,
} from '../notifications/TestMenu';
import { EscalationRows } from './EscalationRows';

const EVENTS: NotificationEvent[] = ['needsYou', 'finished', 'failed', 'mentions'];

export function NotificationsSection() {
  const { t } = useTranslation('settings');
  const save = useSave();
  const notifications = usePreferences((s) => s.notifications);
  const s = useSettingsStore();

  const setNotification = (key: keyof Preferences['notifications'], value: boolean) =>
    save.preferences(key, { notifications: { ...notifications, [key]: value } });

  const { data: system } = useQuery('notifications.status', {});
  const { pending, send, answer } = useNotificationPreview();

  return (
    <>
      {system?.blocked ? (
        <p role="status" className="rounded-md bg-warning-soft px-3 py-2 text-sm text-warning">
          {t('preview.blocked')}
        </p>
      ) : null}
      <SettingGroup
        id="events"
        action={<TestMenu events={EVENTS} disabled={pending} onSend={send} />}
      >
        {EVENTS.map((key) => (
          <SettingRow key={key} id={key} icon={notificationIcons[key]}>
            <SettingSwitch
              rowId={key}
              checked={notifications[key]}
              onCheckedChange={(value) => setNotification(key, value)}
            />
          </SettingRow>
        ))}
      </SettingGroup>
      {system?.blocked ? null : answer}

      <SettingGroup id="delivery">
        <SettingRow id="sounds" icon={Volume2}>
          <SettingSwitch
            rowId="sounds"
            checked={notifications.sounds}
            onCheckedChange={(value) => {
              setNotification('sounds', value);
              // Hearing it is the answer to "what does it sound like?".
              if (value) playChime();
            }}
          />
        </SettingRow>
        <SettingRow id="doNotDisturb" icon={Moon} below={s.doNotDisturb ? <QuietHours /> : null}>
          <SettingSwitch
            rowId="doNotDisturb"
            checked={s.doNotDisturb}
            onCheckedChange={(doNotDisturb) => save.settings('doNotDisturb', { doNotDisturb })}
          />
        </SettingRow>
        <SettingRow id="badge" icon={AppWindow}>
          <SettingSwitch
            rowId="badge"
            checked={s.badge}
            onCheckedChange={(badge) => save.settings('badge', { badge })}
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup advanced id="escalation">
        <EscalationRows />
      </SettingGroup>
    </>
  );
}
