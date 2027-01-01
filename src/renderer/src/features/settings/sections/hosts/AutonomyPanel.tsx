import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, KeyValue, Skeleton, Timestamp } from '@/design-system/primitives';
import { isAstray, useHere } from '@/features/hosts';
import { useQuery, type HostAutonomyStatus, type HostDetailView } from '@/services';
import { formatCost } from '@/shared/lib/format';
import { AutonomyDialog } from './AutonomyDialog';
import { BootNotes, bootText } from './BootService';
import { HostInstalls } from './HostInstalls';
import { HostRoom } from './HostRoom';
import { TurnOffDialog } from './TurnOffDialog';

/**
 * "Run on its own" of one host (L24b §9). It needs Koda on the host, so without that nothing is
 * shown.
 */
export function AutonomyPanel({ host }: { host: HostDetailView }) {
  const { t } = useTranslation('hosts');
  const here = useHere();
  const [open, setOpen] = useState(false);
  if (host.mode !== 'remote-core') return null;
  const on = host.autonomy?.enabled === true;
  return (
    <section
      aria-label={t('autonomy.section', { name: host.name })}
      className="flex flex-col items-start gap-2"
    >
      <h4 className="text-xs font-medium text-fg">{t('autonomy.heading')}</h4>
      {on ? (
        <Running host={host} onEdit={() => setOpen(true)} />
      ) : (
        <>
          <p className="text-xs text-fg-muted">{t('autonomy.off', here)}</p>
          <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
            {t('autonomy.start')}
          </Button>
        </>
      )}
      {open ? <AutonomyDialog host={host} onClose={() => setOpen(false)} /> : null}
    </section>
  );
}

function Running({ host, onEdit }: { host: HostDetailView; onEdit: () => void }) {
  const { t } = useTranslation('hosts');
  const [ending, setEnding] = useState(false);
  const { data, status } = useQuery('hosts.autonomyStatus', { id: host.id as `hst_${string}` });
  return (
    <>
      {data ? (
        <Facts host={host} status={data} />
      ) : status === 'loading' ? (
        <Skeleton lines={3} className="w-full" />
      ) : (
        <p role="alert" className="text-xs text-danger">
          {t('detailsFailed')}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={onEdit}>
          {t('autonomy.edit')}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setEnding(true)}>
          {t('autonomy.turnOff')}
        </Button>
      </div>
      {ending ? <TurnOffDialog host={host} onClose={() => setEnding(false)} /> : null}
    </>
  );
}

function Facts({ host, status }: { host: HostDetailView; status: HostAutonomyStatus }) {
  const { t, i18n } = useTranslation('hosts');
  const { envelope } = status;
  const owed = useQuery('hosts.owed', { id: host.id as `hst_${string}` }).data?.[0];
  const month = envelope?.workspaceMonthMicroUsd;
  const items = [
    {
      label: t('autonomy.lease'),
      value:
        host.maxOfflineDays === null
          ? t('autonomy.leaseOpen')
          : t('autonomy.daysCount', { count: host.maxOfflineDays }),
    },
    {
      label: t('autonomy.orphan'),
      value:
        host.orphanDays === null
          ? t('autonomy.orphanNever')
          : t('autonomy.daysCount', { count: host.orphanDays }),
    },
    {
      label: t('autonomy.envelope'),
      value:
        month === null || month === undefined
          ? t('autonomy.envelopeOpen', { pct: host.envelopePct })
          : t('autonomy.envelopeMonth', {
              pct: host.envelopePct,
              amount: formatCost(month / 1_000_000, i18n.language),
            }),
    },
    { label: t('autonomy.vaultRefs'), value: String(status.vaultRefs) },
    { label: t('autonomy.boot.label'), value: t(`autonomy.boot.state.${bootText(status)}`) },
    ...(host.webhookBase
      ? [{ label: t('autonomy.webhookBase'), value: host.webhookBase, mono: true }]
      : []),
    {
      label: t('autonomy.lastSync'),
      value: status.lastSyncAt ? <Timestamp date={status.lastSyncAt} /> : t('facts.never'),
    },
  ];
  return (
    <>
      <KeyValue items={items} />
      <BootNotes name={host.name} status={status} owed={owed} />
      {status.quiesced ? (
        <p role="status" className="text-xs text-warning">
          {t('autonomy.quiesced')}
        </p>
      ) : null}
      {envelope?.exhausted ? (
        <p role="status" className="text-xs text-warning">
          {t('autonomy.exhausted')}
        </p>
      ) : null}
      {isAstray(host) && status.installs.length > 0 ? (
        <p role="status" className="text-xs text-warning">
          {t('moved.installs')}
        </p>
      ) : null}
      <HostInstalls hostId={host.id} name={host.name} installs={status.installs} />
      {host.devicePath ? <HostRoom host={host} room={status.room} /> : null}
    </>
  );
}
