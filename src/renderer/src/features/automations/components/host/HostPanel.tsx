import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link as RouterLink } from 'react-router';
import { Link } from '@/design-system/primitives';
import { useRemoteHost } from '@/features/hosts';
import { ON_THIS_COMPUTER, runCommand, type CoreAutomation } from '@/services';
import { SwitchRow } from '../SwitchRow';
import { HostInstallState } from './HostInstallState';
import { InstallDialog } from './InstallDialog';

export interface HostPanelProps {
  /** What is saved. Absent for a new one, which no host can have yet. */
  automation: Pick<CoreAutomation, 'id' | 'name' | 'hostInstall'> | undefined;
  /** The host that the form has now. */
  hostId: string;
}

/**
 * Where the automation runs while this computer is off (L18 §5.13.6). A host that may run on its own
 * can get a copy of it. Every other place only says what has to be on.
 */
export function HostPanel({ automation, hostId }: HostPanelProps) {
  const { t } = useTranslation('automations');
  const title = useId();
  const install = automation?.hostInstall;
  // A copy that is there comes first: the form can have another host by now.
  const remote = useRemoteHost(install?.hostId ?? hostId);
  const [asking, setAsking] = useState(false);
  if (!remote && !install)
    return <p className="text-xs text-fg-muted">{t('host_needs_desktop')}</p>;

  const host = remote?.name ?? '';
  const alone = remote?.autonomy?.enabled === true;
  if (!install && (!alone || !automation || !ON_THIS_COMPUTER))
    return (
      <div className="flex flex-col items-start gap-1 text-xs text-fg-muted">
        <p>{t('host_needs_desktop_there', { host })}</p>
        {alone && !automation ? <p>{t('host.saveFirst', { host })}</p> : null}
        {!alone && ON_THIS_COMPUTER ? (
          <Link asChild>
            <RouterLink to="/settings/hosts">{t('host.turnOn', { host })}</RouterLink>
          </Link>
        ) : null}
      </div>
    );
  if (!automation) return null;

  const wanted = install !== undefined && install.desired !== 'removed';
  const change = (on: boolean) => {
    if (on) return setAsking(true);
    void runCommand('automations.uninstallFromHost', { id: automation.id }).catch(() => undefined);
  };
  return (
    <section
      aria-labelledby={title}
      className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-3"
    >
      <h3 id={title} className="text-sm font-medium">
        {t('host.title')}
      </h3>
      <SwitchRow
        label={t('host.switch', { host })}
        hint={install ? undefined : t('host.switchHint')}
        checked={wanted}
        // A host that has not heard of the removal yet cannot get it back in the same moment.
        disabled={!ON_THIS_COMPUTER || (install !== undefined && !wanted)}
        onChange={change}
      />
      {install ? <HostInstallState automation={automation} install={install} /> : null}
      {asking && remote ? (
        <InstallDialog automation={automation} host={remote} onClose={() => setAsking(false)} />
      ) : null}
    </section>
  );
}
