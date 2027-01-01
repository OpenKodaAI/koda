import type { HostInstall } from '@/services';

/** The host may still start it, so this computer does not (L24b §4.8). */
export const isAway = (install: HostInstall | undefined): install is HostInstall =>
  install !== undefined && !install.desktopFires;

/** No version of it ever reached the host. */
export const neverArrived = ({
  revInstalled,
  state,
}: Pick<HostInstall, 'revInstalled' | 'state'>) => revInstalled === null && state === 'installing';

/** What the host has not heard yet, as the key of a sentence with `host`. */
export function owedKey(install: HostInstall | undefined) {
  if (!install?.controlOwed || install.state === 'desktop') return null;
  if (install.desired === 'removed') return 'removal_owed';
  if (neverArrived(install)) return 'install_owed';
  return install.desired === 'paused' ? 'pause_owed' : 'start_fresh_owed';
}
