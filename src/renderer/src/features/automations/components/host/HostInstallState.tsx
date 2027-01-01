import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDates } from '@/shared/preferences';
import { Button, KeyValue, Timestamp } from '@/design-system/primitives';
import { useHostName } from '@/features/hosts';
import { ON_THIS_COMPUTER, type CoreAutomation, type HostInstall } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { isAway, neverArrived } from '../../lib/host-install';
import { HostOwedNote } from './HostOwedNote';
import { TakeOverDialog } from './TakeOverDialog';

/** What the host was told, what it said back, and until when it goes on without this computer. */
export function HostInstallState({
  automation,
  install,
}: {
  automation: Pick<CoreAutomation, 'id' | 'name'>;
  install: HostInstall;
}) {
  const { t } = useTranslation('automations');
  const dates = useDates();
  const nameOf = useHostName();
  const [taking, setTaking] = useState(false);
  const { desired, desiredReason, observed, leaseEndsAt, lastHostRunAt, lastSyncAt } = install;
  const known = desiredReason ? `paused.${desiredReason}.short` : '';
  const when = (at: string | null, never: string) => (at ? <Timestamp date={at} /> : never);
  return (
    <div className="flex flex-col gap-2">
      <KeyValue
        items={[
          { label: t('host.state'), value: t(`host.states.${install.state}`) },
          {
            label: t('host.desired'),
            value: `${t(`host.wanted.${desired}`)}${
              known ? ` · ${t(known, { defaultValue: desiredReason })}` : ''
            }`,
          },
          {
            label: t('host.observed'),
            value: observed
              ? t(`paused.${observed.pausedReason}.short`, { defaultValue: observed.pausedReason })
              : t('host.same'),
          },
          { label: t('host.lastRun'), value: when(lastHostRunAt, t('run.never')) },
          { label: t('host.lastSync'), value: when(lastSyncAt, t('host.neverSynced')) },
          {
            label: t('host.lease'),
            value: leaseEndsAt ? dates.dateTime(leaseEndsAt) : t('host.noLease'),
          },
        ]}
      />
      {install.error ? (
        <p role="alert" className="text-xs text-danger">
          {t('host.failed', { host: nameOf(install.hostId) })}{' '}
          {translateMessage({ key: install.error })}
        </p>
      ) : null}
      <HostOwedNote install={install} />
      <p className="text-xs text-fg-muted">{t('host_offline_tools')}</p>
      {ON_THIS_COMPUTER && isAway(install) ? (
        <Button size="sm" className="self-start" onClick={() => setTaking(true)}>
          {t(neverArrived(install) ? 'host.runHere' : 'host.takeOver')}
        </Button>
      ) : null}
      <TakeOverDialog
        automation={{ ...install, id: automation.id, name: automation.name }}
        open={taking}
        onOpenChange={setTaking}
      />
    </div>
  );
}
