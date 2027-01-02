import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DeviceList, LifetimeChoice, PairButton, RemoteState } from '@/features/remote';
import { useCommand, type RemoteReach, type RemoteStatus } from '@/services';
import { Button } from '@/design-system/primitives';
import { translateMessage } from '@/shared/i18n/translate-message';
import { LocalOnly } from '../components/LocalOnly';
import { QueryNotice } from '../components/QueryNotice';
import { SettingGroup } from '../components/SettingGroup';
import { SettingRow } from '../components/SettingRow';
import { SettingSwitch } from '../components/SettingSwitch';
import { useSettingsStore } from '../lib/settings-store';
import { useSettingValues } from '../lib/use-setting-values';
import { ReachFields } from '../remote/ReachFields';
import { ReachRow } from '../remote/ReachRow';
import { TailscaleStep } from '../remote/TailscaleStep';
import { useRemote } from '../remote/use-remote';
import { WebhookAddress } from './WebhookAddress';

/** Settings → Remote access (L24 §9): the way in, the devices, and the address of webhooks. */
export function RemoteSection() {
  const remote = useRemote();
  const { values } = useSettingValues();
  const status = remote.query.data;
  if (!status) return <QueryNotice query={remote.query} />;
  const base = values?.['automations.webhookBaseUrl'];
  return (
    // The computers over SSH are above it on the same page.
    <LocalOnly said>
      <WayIn status={status} remote={remote} />
      <Devices status={status} configure={remote.configure} />
      {values ? (
        <SettingGroup advanced id="remoteWebhooks">
          <WebhookAddress value={typeof base === 'string' ? base : null} disabled={false} />
        </SettingGroup>
      ) : null}
    </LocalOnly>
  );
}

type Configure = ReturnType<typeof useRemote>['configure'];

function WayIn({ status, remote }: { status: RemoteStatus; remote: ReturnType<typeof useRemote> }) {
  const { t } = useTranslation('settings');
  const enable = useCommand('remote.enable');
  const disable = useCommand('remote.disable');
  const [picked, setPicked] = useState<RemoteReach>();
  const { configure } = remote;
  const alwaysAwake = useSettingsStore((values) => values.keepAwake);
  const reach = picked ?? status.reach;
  const lacksAddress = (next: RemoteReach) =>
    (next === 'tunnel' && !status.publicOrigin) || (next === 'relay' && !status.relay);
  const pick = (next: RemoteReach) => {
    setPicked(next);
    // Without its address the Core would refuse it, so the address and the pick go together.
    if (next !== status.reach && !lacksAddress(next))
      void configure('remoteReach', { reach: next }).then((saved) => {
        if (!saved) setPicked(undefined);
      });
  };
  const switching = enable.state === 'pending' || disable.state === 'pending';
  const error = remote.error ?? (status.enabled ? disable.error : enable.error);
  return (
    <SettingGroup id="remoteAccess">
      <SettingRow
        id="remoteEnabled"
        below={
          <div className="flex flex-col gap-1.5">
            <RemoteState status={status} />
            <TailscaleStep status={status} />
            {status.state === 'error' ? (
              <Button
                size="sm"
                className="self-start"
                loading={switching}
                onClick={() => void enable.run({})}
              >
                {t('common:actions.retry')}
              </Button>
            ) : null}
            {error ? (
              <p role="alert" className="text-xs text-danger">
                {translateMessage(error.messageRef)}
              </p>
            ) : null}
          </div>
        }
      >
        <SettingSwitch
          rowId="remoteEnabled"
          checked={status.enabled}
          disabled={switching}
          onCheckedChange={(on) => void (on ? enable.run({}) : disable.run({}))}
        />
      </SettingRow>
      <ReachRow
        value={reach}
        live={status.state === 'listening'}
        waiting={reach !== status.reach && lacksAddress(reach)}
        onPick={pick}
      />
      <ReachFields status={status} reach={reach} configure={configure} />
      {/* The computer is awake for as long as Koda is open, so there is nothing to choose here. */}
      {alwaysAwake ? null : (
        <SettingRow id="remoteKeepAwake" detail={t('remote:awake')}>
          <SettingSwitch
            rowId="remoteKeepAwake"
            checked={status.keepAwake}
            onCheckedChange={(keepAwake) => void configure('remoteKeepAwake', { keepAwake })}
          />
        </SettingRow>
      )}
    </SettingGroup>
  );
}

function Devices({ status, configure }: { status: RemoteStatus; configure: Configure }) {
  const { t } = useTranslation('settings');
  const listening = status.state === 'listening';
  return (
    <SettingGroup
      id="remoteDevices"
      description={listening ? undefined : t('remoteAccess.pairNeedsOn')}
      action={<PairButton days={status.deviceLifetimeDays} disabled={!listening} />}
    >
      <SettingRow id="deviceLifetime">
        <LifetimeChoice
          label={t('rows.deviceLifetime.label')}
          value={status.deviceLifetimeDays}
          onChange={(deviceLifetimeDays) =>
            void configure('deviceLifetime', { deviceLifetimeDays })
          }
        />
      </SettingRow>
      <SettingRow
        id="remoteDeviceList"
        below={
          <DeviceList
            biometrics={listening && status.reach !== 'local' && status.reach !== 'lan'}
          />
        }
      />
    </SettingGroup>
  );
}
