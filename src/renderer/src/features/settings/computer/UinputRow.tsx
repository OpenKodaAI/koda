import { Copy } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, toast } from '@/design-system/primitives';
import { runCommand } from '@/services';
import { SettingRow } from '../components/SettingRow';
import { SettingSwitch } from '../components/SettingSwitch';
import { useSettingsStore } from '../lib/settings-store';

/** L23 §5.4: gives the person at the screen access to `/dev/uinput`. Koda installs nothing. */
export const UINPUT_RULE =
  'KERNEL=="uinput", SUBSYSTEM=="misc", TAG+="uaccess", OPTIONS+="static_node=uinput"';
/** `uaccess` works only in a file that sorts before `73-seat-late.rules`. */
export const UINPUT_RULE_FILE = '/etc/udev/rules.d/60-koda-uinput.rules';

/**
 * The input without the portal of the desktop (L23 §5.4). Turning it on opens a question of the
 * system first. "No" stores nothing and needs no words here: the switch stays off.
 */
export function UinputRow({ on }: { on: unknown }) {
  const { t } = useTranslation('settings');
  const markSaved = useSettingsStore((state) => state.markSaved);
  const [asking, setAsking] = useState(false);

  const change = async (value: boolean) => {
    setAsking(true);
    await runCommand(
      'settings.set',
      { key: 'computer.desktop.uinputOptIn', value },
      { cancelNotice: false },
    ).then(
      () => markSaved('uinputOptIn'),
      // The data layer said why, unless the person said no.
      () => undefined,
    );
    setAsking(false);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(UINPUT_RULE);
      toast({ title: t('computer.uinput.copied') });
    } catch {
      toast({ title: t('computer.uinput.copyFailed'), tone: 'danger' });
    }
  };

  return (
    <SettingRow
      id="uinputOptIn"
      below={
        <div className="flex flex-col items-start gap-2 text-xs text-fg-secondary">
          <p>{t('computer.uinput.rule', { file: UINPUT_RULE_FILE })}</p>
          <code className="w-full rounded-md border border-line bg-inset px-2.5 py-2 font-mono text-xs wrap-anywhere text-fg-secondary select-all">
            {UINPUT_RULE}
          </code>
          <Button size="sm" icon={<Copy strokeWidth={1.75} />} onClick={() => void copy()}>
            {t('computer.uinput.copy')}
          </Button>
        </div>
      }
    >
      {typeof on === 'boolean' ? (
        <SettingSwitch
          rowId="uinputOptIn"
          checked={on}
          disabled={asking}
          onCheckedChange={(next) => void change(next)}
        />
      ) : (
        <span className="text-xs text-fg-muted">{t('query.unavailable')}</span>
      )}
    </SettingRow>
  );
}
