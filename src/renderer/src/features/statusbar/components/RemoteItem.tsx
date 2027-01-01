import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import { useNavigate } from 'react-router';
import { conceptIcons } from '@/design-system/icons';
import { Button } from '@/design-system/primitives';
import { useQuery, type StatusSnapshotEntity } from '@/services';
import { cn } from '@/shared/lib/cn';
import { ListState } from './ListState';
import { PopoverSection } from './PopoverSection';
import { StatusItem } from './StatusItem';

type RemoteState = NonNullable<StatusSnapshotEntity['remote']>;
export interface RemoteItemProps {
  remote: RemoteState | undefined;
  now: number;
  measure?: boolean;
}

const Remote = conceptIcons.remote;

/** Remote access while it is on: how many devices are connected, and amber when it does not work. */
export function RemoteItem({ remote, now, measure }: RemoteItemProps) {
  const { t } = useTranslation('statusbar');
  if (!remote) return null;
  const broken = remote.state === 'error';
  const text = t('remote.devices', { count: remote.devicesConnected });
  return (
    <StatusItem
      measure={measure}
      align="end"
      description={broken ? t('remote.broken') : t('remote.label')}
      popover={<RemotePopover connected={remote.devicesConnected} broken={broken} now={now} />}
    >
      <Remote strokeWidth={1.75} className={cn(broken && 'text-warning')} />
      <span className={cn('tabular', broken && 'text-warning')}>{text}</span>
    </StatusItem>
  );
}

/**
 * The paired devices, the one that was here last on top. The Core counts the connections and does
 * not say whose they are, so no device is said to be connected.
 */
function RemotePopover({
  connected,
  broken,
  now,
}: {
  connected: number;
  broken: boolean;
  now: number;
}) {
  const { t } = useTranslation('statusbar');
  const dates = useDates();
  const navigate = useNavigate();
  const query = useQuery('remote.devices.list', {});
  const paired = query.data
    ?.filter(({ state }) => state === 'active')
    .sort((a, b) => (b.lastSeenAt ?? '').localeCompare(a.lastSeenAt ?? ''));
  return (
    <PopoverSection
      title={t('remote.paired')}
      meta={
        <span className="text-xs text-fg-muted">{t('remote.connected', { count: connected })}</span>
      }
      className="flex flex-col gap-1"
    >
      {broken ? <p className="text-xs text-warning">{t('remote.broken')}</p> : null}
      <ListState query={query} empty={paired?.length === 0 ? t('remote.none') : undefined} />
      {paired?.map((device) => (
        <div key={device.id} className="flex items-center gap-2 py-1 text-xs">
          <span className="min-w-0 flex-1 truncate text-fg">{device.name}</span>
          <span className="shrink-0 text-2xs text-fg-muted">
            {device.lastSeenAt
              ? t('remote.seen', {
                  time: dates.relative(device.lastSeenAt, now),
                })
              : t('remote.never')}
          </span>
        </div>
      ))}
      <Button
        size="sm"
        variant="ghost"
        className="self-start"
        onClick={() => void navigate('/settings/remote')}
      >
        {t('remote.manage')}
      </Button>
    </PopoverSection>
  );
}
