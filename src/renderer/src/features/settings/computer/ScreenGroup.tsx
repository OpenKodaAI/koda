import { useTranslation } from 'react-i18next';
import { Badge } from '@/design-system/primitives';
import type { ComputerStatus } from '@/services';
import { SettingGroup } from '../components/SettingGroup';
import { PermissionRow } from './PermissionRow';
import { BooleanRow, NumberRow, type ComputerSettings } from './SettingRows';
import { UinputRow } from './UinputRow';

/** The control of this computer: experimental, off at start, and what the system must allow. */
export function ScreenGroup({
  settings,
  status,
}: {
  settings: ComputerSettings;
  status: ComputerStatus['desktop'];
}) {
  const { t } = useTranslation('settings');
  const { platformSupport, permissions, needsRelaunch } = status;
  const unavailable = platformSupport === 'unavailable';
  // The way into a Wayland desktop is its portal, unless the portal has not answered yet (L23 §5.4).
  const unknown =
    platformSupport === 'wayland-portal' && permissions.accessibility === 'not-determined';
  return (
    <>
      <SettingGroup id="computerScreen">
        <BooleanRow
          id="desktopEnabled"
          name="computer.desktop.enabled"
          settings={settings}
          badge={
            <Badge tone="warning" variant="soft">
              {t('computer.experimental')}
            </Badge>
          }
          below={
            <>
              {platformSupport === 'native' ? null : (
                <p className="text-xs text-fg-secondary">
                  {t(`computer.support.${unknown ? 'unknown' : platformSupport}`)}
                </p>
              )}
              {needsRelaunch ? (
                <p role="alert" className="text-xs text-warning">
                  {t('computer.needsRelaunch')}
                </p>
              ) : null}
            </>
          }
        />
        <PermissionRow
          id="permissionScreen"
          kind="screen"
          state={permissions.screen}
          unavailable={unavailable}
        />
        <PermissionRow
          id="permissionAccessibility"
          kind="accessibility"
          state={permissions.accessibility}
          unavailable={unavailable}
          noSettings={unknown}
        />
        {platformSupport === 'wayland-no-portal' ? (
          <UinputRow on={settings.values?.['computer.desktop.uinputOptIn']} />
        ) : null}
      </SettingGroup>
      <SettingGroup advanced id="screenLimits">
        <NumberRow
          id="desktopMaxMinutes"
          name="computer.desktop.maxSessionMinutes"
          min={1}
          max={120}
          unit="minutes"
          settings={settings}
        />
        <NumberRow
          id="desktopMaxActions"
          name="computer.desktop.maxActions"
          min={10}
          max={2_000}
          unit="actions"
          settings={settings}
        />
        <NumberRow
          id="desktopTypeDelay"
          name="computer.desktop.typeDelayMs"
          min={0}
          max={50}
          unit="milliseconds"
          settings={settings}
        />
      </SettingGroup>
    </>
  );
}
