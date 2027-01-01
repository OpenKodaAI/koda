import type { StatusTone } from '@/design-system/primitives';
import type { HostDetailView, HostLinkState, HostView } from '@/services';

/** What the row of a host says about its connection (L24b §4.1). */
export type HostState = HostLinkState | 'local' | 'offline';

export function hostState(host: Pick<HostView, 'kind' | 'linkState' | 'status'>): HostState {
  if (host.kind === 'local') return 'local';
  if (host.linkState) return host.linkState;
  return host.status === 'online'
    ? 'online'
    : host.status === 'connecting'
      ? 'connecting'
      : 'offline';
}

const TONES: Record<HostState, StatusTone> = {
  local: 'success',
  online: 'success',
  connecting: 'warning',
  verifying: 'warning',
  authenticating: 'warning',
  backoff: 'warning',
  awaiting_trust: 'warning',
  needs_user: 'warning',
  blocked: 'danger',
  failed: 'danger',
  idle: 'neutral',
  offline: 'neutral',
};
export const hostTone = (state: HostState): StatusTone => TONES[state];

const MOVING: readonly HostState[] = ['connecting', 'verifying', 'authenticating', 'backoff'];
/** Koda is working on the connection, so the dot moves. */
export const isMoving = (state: HostState) => MOVING.includes(state);

/** What stops a connection until the person answers. */
export type LinkQuestion = 'trust' | 'changed-key' | 'proxy';
export type HostQuestion = LinkQuestion | 'reenable';
/** The steps that the page of the hosts takes for what stands under a host. */
export type HostStep = 'reenable' | 'edit' | 'give-up' | 'later' | 'namespace';

/** Another computer answers, and the one with its automations is out of reach (L24b §5.23.1). */
export const isAstray = (host: Pick<HostView, 'error'>) =>
  host.error?.key.replace(/^errors\./, '') === 'host.place_changed';

/** A copy of this Koda with the same data uses the host (L24b §5.22). */
export const isRival = (host: Pick<HostView, 'error'>) =>
  host.error?.key.replace(/^errors\./, '') === 'host.link_busy';

/** What only the person can answer before the connection goes on. */
export function hostQuestion(host: HostView): HostQuestion | undefined {
  const state = hostState(host);
  if (state === 'awaiting_trust') return 'trust';
  if (state === 'blocked') return 'changed-key';
  const error = host.error?.key;
  // Its key file was open to others, so only a person may let it have the credentials again.
  if (error === 'vault.key_file_insecure') return 'reenable';
  return state === 'needs_user' && error === 'host.proxy_command_unconfirmed' ? 'proxy' : undefined;
}

export function questionOfError(code: string | undefined): LinkQuestion | undefined {
  switch (code) {
    case 'host.untrusted_key':
      return 'trust';
    case 'host.key_mismatch':
      return 'changed-key';
    case 'host.proxy_command_unconfirmed':
      return 'proxy';
    default:
      return undefined;
  }
}

/** `user@address:port`, without what is not known or is the usual port. */
export function addressLine(host: HostDetailView): string {
  const place = host.address ?? host.sshConfigAlias ?? '';
  const port = host.port === 22 ? '' : `:${host.port}`;
  return `${host.username ? `${host.username}@` : ''}${place}${port}`;
}
