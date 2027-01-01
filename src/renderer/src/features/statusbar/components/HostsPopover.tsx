import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import { useNavigate } from 'react-router';
import { Button } from '@/design-system/primitives';
import { HostDot, hostState, useHosts, useMetricsText } from '@/features/hosts';
import type { HostView, StatusSnapshotEntity } from '@/services';
import { cn } from '@/shared/lib/cn';
import { ListState } from './ListState';
import { PopoverSection } from './PopoverSection';

type OwnHost = StatusSnapshotEntity['autonomousHosts'][number];

export interface HostsPopoverProps {
  online: number;
  total: number;
  /** Hosts that go on with automations while this computer is away (L22 §5.8). */
  autonomous: OwnHost[];
  now: number;
}

/** Each host with its state, and what a host does on its own. */
export function HostsPopover({ online, total, autonomous, now }: HostsPopoverProps) {
  const { t } = useTranslation('statusbar');
  const dates = useDates();
  const navigate = useNavigate();
  const { query, hosts } = useHosts();
  const away = new Map<string, OwnHost>(autonomous.map((host) => [host.hostId, host]));
  const own = (host: OwnHost | undefined) => {
    if (!host) return null;
    const at = host.state === 'likely-stopped-offline-limit' ? host.leaseEndsAt : host.lastSyncAt;
    return t(`hosts.own.${host.state}`, {
      count: host.installed,
      time: at ? dates.relative(at, now) : t('sync.never'),
    });
  };

  return (
    <PopoverSection
      title={t('hosts.title')}
      meta={
        <span className="text-xs text-fg-muted tabular">
          {online}/{total}
        </span>
      }
      className="flex flex-col gap-1"
    >
      <ListState query={query} empty={undefined} />
      {(hosts ?? []).map((host) => (
        <HostLine
          key={host.id}
          host={host}
          now={now}
          own={own(away.get(host.id))}
          onRaise={
            away.get(host.id)?.state === 'paused-envelope'
              ? () => void navigate('/settings/hosts')
              : undefined
          }
        />
      ))}
      <Button
        size="sm"
        variant="ghost"
        className="self-start"
        onClick={() => void navigate('/settings/hosts')}
      >
        {t('hosts.manage')}
      </Button>
    </PopoverSection>
  );
}

/** What the host runs now, or when it was last seen. */
function HostLine({
  host,
  now,
  own,
  onRaise,
}: {
  host: HostView;
  now: number;
  own: string | null;
  /** Its share of the budgets is used up. The person changes it in Settings. */
  onRaise: (() => void) | undefined;
}) {
  const { t } = useTranslation('statusbar');
  const dates = useDates();
  const metrics = useMetricsText(host.metrics);
  const seen =
    host.status === 'offline' && host.lastSeenAt
      ? t('hosts.lastSeen', {
          time: dates.relative(host.lastSeenAt, now),
        })
      : undefined;
  const runs = host.activeRuns ? t('hosts.runs', { count: host.activeRuns }) : undefined;
  const line = [runs, host.status === 'online' ? metrics : seen].filter(Boolean).join(' · ');
  return (
    <div className="flex items-start gap-2 py-1 text-xs">
      <span className="flex h-4 items-center">
        <HostDot host={host} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn('truncate', host.status === 'offline' ? 'text-fg-muted' : 'text-fg')}>
          {host.name}
        </span>
        {host.address ? (
          <span className="truncate font-mono text-2xs text-fg-muted">{host.address}</span>
        ) : null}
        {line ? <span className="text-2xs text-fg-secondary">{line}</span> : null}
        {own ? <span className="text-2xs text-fg-secondary">{own}</span> : null}
        {onRaise ? (
          <Button
            size="sm"
            variant="ghost"
            className="self-start"
            aria-label={t('hosts.raiseLabel', { name: host.name })}
            onClick={onRaise}
          >
            {t('hosts.raise')}
          </Button>
        ) : null}
      </span>
      <span className="shrink-0 text-2xs text-fg-muted">{t(`hosts:state.${hostState(host)}`)}</span>
    </div>
  );
}
