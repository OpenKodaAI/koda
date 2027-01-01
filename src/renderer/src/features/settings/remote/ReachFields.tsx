import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import { RelaySetup } from '@/features/remote';
import type { RemoteReach, RemoteStatus } from '@/services';
import { NumberSetting } from '../components/NumberSetting';
import { SettingRow } from '../components/SettingRow';
import { parseHeader, parseOrigin, parseRelay } from './addresses';
import { RemoteAddress } from './RemoteAddress';
import type { Remote } from './use-remote';

export interface ReachFieldsProps {
  status: RemoteStatus;
  /** What is picked: its address is saved together with the pick. */
  reach: RemoteReach;
  configure: Remote['configure'];
}

/** The values that the picked way asks for. The others keep theirs and are not shown. */
export function ReachFields({ status, reach, configure }: ReachFieldsProps) {
  const { t } = useTranslation('settings');
  const dates = useDates();
  return (
    <>
      {reach === 'tunnel' ? (
        <>
          <RemoteAddress
            id="remotePublicOrigin"
            value={status.publicOrigin}
            placeholder="https://koda.example.com"
            parse={parseOrigin}
            invalid={t('automations.addressInvalid')}
            onSave={(publicOrigin) =>
              configure('remotePublicOrigin', {
                publicOrigin,
                ...(publicOrigin && status.reach !== reach ? { reach } : {}),
              })
            }
          />
          <RemoteAddress
            id="remoteClientHeader"
            value={status.tunnelClientHeader}
            placeholder="CF-Connecting-IP"
            parse={parseHeader}
            invalid={t('remoteAccess.headerInvalid')}
            onSave={(tunnelClientHeader) => configure('remoteClientHeader', { tunnelClientHeader })}
          />
        </>
      ) : null}
      {reach === 'relay' ? (
        <RemoteAddress
          id="remoteRelayUrl"
          value={status.relay?.url}
          placeholder="https://relay.example.com"
          parse={parseRelay}
          invalid={t('remoteAccess.relayInvalid')}
          note={status.relay ? <RelaySetup roomId={status.relay.roomId} /> : null}
          onSave={(relayUrl) =>
            configure('remoteRelayUrl', {
              relayUrl,
              ...(relayUrl && status.reach !== reach ? { reach } : {}),
            })
          }
        />
      ) : (
        <NumberSetting
          id="remotePort"
          value={status.port}
          min={1_024}
          max={65_535}
          plain
          onSave={(port) => configure('remotePort', { port })}
        />
      )}
      {reach === 'lan' ? (
        <SettingRow
          id="remoteCertificate"
          below={
            status.tls ? (
              <div className="flex flex-col gap-1">
                <p className="font-mono text-xs break-all text-fg-secondary">
                  {status.tls.fingerprint}
                </p>
                <p className="text-xs text-fg-muted">
                  {t('remoteAccess.certificateUntil', {
                    date: dates.date(status.tls.expiresAt),
                  })}
                </p>
              </div>
            ) : (
              <p className="text-xs text-fg-muted">{t('remoteAccess.certificateLater')}</p>
            )
          }
        />
      ) : null}
    </>
  );
}
