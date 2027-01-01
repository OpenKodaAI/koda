import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Timestamp } from '@/design-system/primitives';
import { TakeOverDialog } from '@/features/automations';
import { ON_THIS_COMPUTER, type HostAutonomyInstall } from '@/services';

/** What one install is doing, in the order of what a person has to know first (L24b §4.8). */
export function installText(one: HostAutonomyInstall) {
  if (one.uninstallOwed || one.state === 'uninstall_owed') return 'removing';
  if (one.state === 'desktop') return 'here';
  if (one.state === 'installing' || one.revInstalled === null) return 'waiting';
  if (one.desired === 'paused' && one.observed?.state !== 'paused') return 'pausing';
  if (one.observed?.state === 'paused') return 'paused';
  return one.revInstalled < one.revWanted ? 'older' : 'installed';
}

/** The automations that run on a host without this computer. */
export function HostInstalls({
  hostId,
  name,
  installs,
}: {
  hostId: string;
  name: string;
  installs: readonly HostAutonomyInstall[];
}) {
  const { t } = useTranslation('hosts');
  const [taking, setTaking] = useState<HostAutonomyInstall>();
  if (installs.length === 0)
    return <p className="text-xs text-fg-muted">{t('autonomy.noInstalls', { name })}</p>;
  return (
    <ul aria-label={t('autonomy.installs')} className="flex w-full flex-col gap-1">
      {installs.map((one) => (
        <li key={one.installId} className="flex flex-wrap items-center gap-x-2 text-xs">
          <span className="text-fg">{one.name}</span>
          <span className="text-fg-muted">
            {t(`autonomy.install.${installText(one)}`, { name })}
            {one.leaseUntil ? (
              <>
                {' '}
                · {t('autonomy.leaseUntil')} <Timestamp date={one.leaseUntil} />
              </>
            ) : null}
          </span>
          {ON_THIS_COMPUTER && installText(one) !== 'here' ? (
            <Button
              size="sm"
              variant="ghost"
              aria-label={t('autonomy.takeOver', { automation: one.name })}
              onClick={() => setTaking(one)}
            >
              {t('automations:host.takeOver')}
            </Button>
          ) : null}
        </li>
      ))}
      {taking ? (
        <TakeOverDialog
          automation={{ ...taking, id: taking.automationId, hostId }}
          open
          onOpenChange={() => setTaking(undefined)}
        />
      ) : null}
    </ul>
  );
}
