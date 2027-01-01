import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Skeleton } from '@/design-system/primitives';
import { useQuery, type DeviceView } from '@/services';
import { DeviceDialogs, type DeviceAsk } from './DeviceDialogs';
import { DeviceRow, type DeviceAction } from './DeviceRow';

export interface DeviceListProps {
  /** Devices can confirm with biometrics over the address of now (L24 §5.1). */
  biometrics: boolean;
}

/** Every device that was paired. A revoked one stays in the list with that word (L24 §4.3). */
export function DeviceList({ biometrics }: DeviceListProps) {
  const { t } = useTranslation('remote');
  const devices = useQuery('remote.devices.list', {});
  const [ask, setAsk] = useState<DeviceAsk>();
  if (!devices.data)
    return devices.status === 'loading' ? (
      <Skeleton lines={2} className="py-3" />
    ) : (
      <div
        role="alert"
        className="flex flex-wrap items-center gap-2 py-3 text-sm text-fg-secondary"
      >
        {t('devices.failed')}
        <Button size="sm" variant="secondary" onClick={() => void devices.refetch()}>
          {t('devices.retry')}
        </Button>
      </div>
    );
  const list = [...devices.data].sort(
    (a, b) => Number(a.state === 'revoked') - Number(b.state === 'revoked'),
  );
  const act = (action: DeviceAction, device: DeviceView) =>
    setAsk({ action, id: device.id, open: true });
  return (
    <>
      {list.length === 0 ? (
        <p className="py-3 text-xs text-fg-muted">{t('devices.empty')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {list.map((device) => (
            <DeviceRow key={device.id} device={device} biometrics={biometrics} onAction={act} />
          ))}
        </ul>
      )}
      <DeviceDialogs
        ask={ask}
        device={ask && list.find(({ id }) => id === ask.id)}
        onClose={() => setAsk((now) => now && { ...now, open: false })}
      />
    </>
  );
}
