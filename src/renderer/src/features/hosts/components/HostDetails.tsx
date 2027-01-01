import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { KeyValue, Skeleton, Timestamp } from '@/design-system/primitives';
import { useQuery, type HostDetailView, type HostView } from '@/services';
import { hostScreen, type HostScreen } from '../lib/screen';
import { addressLine } from '../lib/state';
import { ForwardsPanel } from './ForwardsPanel';
import { HostCore } from './HostCore';
import { LiveMetrics } from './HostMetricsLine';
import { HostProbe } from './HostProbe';
import { HostRuntimes } from './HostRuntimes';
import { HostWay } from './HostWay';
import { SandboxNotes } from './SandboxLabel';
import { WindowsDifferences } from './WindowsDifferences';

export interface HostDetailsProps {
  host: HostView;
  autonomy: (host: HostDetailView) => ReactNode;
}
/** All that Koda knows of one host. What it never read is said to be unknown. */
export function HostDetails({ host, autonomy }: HostDetailsProps) {
  const { t } = useTranslation('hosts');
  const { data, status } = useQuery('hosts.get', { id: host.id as `hst_${string}` });
  if (data) return <Facts host={data} autonomy={autonomy} />;
  if (status === 'loading') return <Skeleton lines={4} className="pt-3" />;
  return (
    <p role="alert" className="pt-3 text-xs text-danger">
      {t('detailsFailed')}
    </p>
  );
}

const SHORT: Partial<Record<HostScreen, string>> = {
  ...{ unknown: 'unknown', ready: 'yes', macReady: 'yes', windowsReady: 'yes' },
};

function Facts({ host, autonomy }: HostDetailsProps & { host: HostDetailView }) {
  const { t } = useTranslation('hosts');
  const caps = host.capabilities;
  const screen = hostScreen(host, useQuery('computer.status', {}).data?.desktop.enabled);
  const key = host.hostKey;
  const items = [
    { label: t('facts.address'), value: addressLine(host), mono: true },
    ...(host.transport === 'system-ssh'
      ? [{ label: t('facts.connection'), value: t('transport.system-ssh') }]
      : []),
    { label: t('facts.signIn'), value: t(`auth.${host.auth}`) },
    { label: t('facts.system'), value: caps ? `${caps.os} · ${caps.arch}` : t('facts.unknown') },
    { label: t('facts.shell'), value: caps?.shell ?? t('facts.unknown'), mono: true },
    { label: t('facts.git'), value: caps ? (caps.git ?? t('facts.missing')) : t('facts.unknown') },
    { label: t('facts.screen'), value: t(`screen.short.${SHORT[screen] ?? 'no'}`) },
    ...(caps?.posix?.supervisor === 'sh'
      ? [{ label: t('facts.supervisor'), value: t('facts.supervisorShell') }]
      : []),
    { label: t('facts.concurrency'), value: String(host.concurrency) },
  ];
  const half = Math.ceil(items.length / 2);
  // Too long for half a column.
  const wide = [
    ...(host.status === 'online'
      ? [{ label: t('facts.now'), value: <LiveMetrics host={host} /> }]
      : [
          {
            label: t('facts.lastSeen'),
            value: host.lastSeenAt ? <Timestamp date={host.lastSeenAt} /> : t('facts.never'),
          },
        ]),
    {
      label: t('facts.key'),
      value: key ? (
        <span className="break-all whitespace-normal">{`${key.alg} ${key.sha256}`}</span>
      ) : (
        t('facts.noKey')
      ),
      mono: true,
    },
  ];
  return (
    <div className="flex flex-col gap-4 pt-3">
      <div className="@container flex flex-col">
        <div className="grid grid-cols-1 gap-x-10 @lg:grid-cols-2">
          <KeyValue items={items.slice(0, half)} />
          <KeyValue items={items.slice(half)} />
        </div>
        <KeyValue items={wide} />
      </div>
      <HostProbe host={host} />
      {host.jumpHostIds ? <HostWay ids={host.jumpHostIds} /> : null}
      {host.sandbox ? (
        <SandboxNotes sandbox={host.sandbox} windows={Boolean(caps?.windows)} />
      ) : null}
      {screen === 'unknown' ? null : (
        <p className="text-xs text-fg-secondary">{t(`screen.${screen}`)}</p>
      )}
      {caps?.windows ? <WindowsDifferences caps={caps.windows} /> : null}
      {host.agentForwarding ? (
        <p className="text-xs text-warning">{t('agentForwardingOn')}</p>
      ) : null}
      <HostCore host={host} />
      <HostRuntimes host={host} />
      {autonomy(host)}
      <ForwardsPanel host={host} />
      <p className="text-xs text-fg-muted">{t('stopsWithHost')}</p>
    </div>
  );
}
