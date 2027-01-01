import { useTranslation } from 'react-i18next';
import { PairButton, RelaySetup } from '@/features/remote';
import { useQuery, type HostAutonomyStatus, type HostDetailView } from '@/services';

export interface HostRoomProps {
  host: HostDetailView;
  room: HostAutonomyStatus['room'];
}

/** Where the devices of the person answer a host while this computer is off (L24b §5.18.1). */
export function HostRoom({ host, room }: HostRoomProps) {
  const { t } = useTranslation('hosts');
  const remote = useQuery('remote.status', {});
  const { name, id } = host;
  const state =
    remote.data && !remote.data.relay
      ? 'noRelay'
      : host.status !== 'online'
        ? 'away'
        : room?.attached
          ? 'attached'
          : 'joining';
  return (
    <div className="flex w-full flex-col items-start gap-2">
      <h5 className="text-xs font-medium text-fg">{t('autonomy.devicePath')}</h5>
      <p role="status" className="text-xs text-fg-muted">
        {t(state === 'noRelay' ? 'autonomy.noRelay' : `autonomy.room.${state}`, { name })}
      </p>
      {room ? <RelaySetup roomId={room.id} /> : null}
      <PairButton
        host={{ id: id as `hst_${string}`, name }}
        days={remote.data?.deviceLifetimeDays ?? null}
        disabled={!room?.attached}
      />
    </div>
  );
}
