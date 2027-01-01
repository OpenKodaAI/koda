import type { HostView } from '@/services';

/** What the card of a host says about the Koda there, and the one step that helps (L24b §5.22). */
export interface CoreNeeds {
  /** A text under `core.` in the strings of the feature. */
  text:
    | 'none'
    | 'installing'
    | 'install_failed'
    | 'installed'
    | 'other'
    | 'update_pending'
    | 'incompatible'
    | 'newer_on_host'
    | 'leaving';
  step?: 'install' | 'again' | 'update' | 'stop' | 'repair' | 'here';
}

/** Nothing for a host that never had one and does not want one. */
export function coreNeeds(
  host: Pick<HostView, 'mode' | 'coreState' | 'coreVersion'>,
  own: string | undefined,
): CoreNeeds | undefined {
  const state = host.coreState ?? 'none';
  if (host.mode !== 'remote-core') return state === 'none' ? undefined : { text: 'leaving' };
  switch (state) {
    case 'none':
      return { text: 'none', step: 'install' };
    case 'installing':
      return { text: 'installing' };
    case 'install_failed':
      return { text: 'install_failed', step: 'again' };
    case 'installed':
      return own === undefined || host.coreVersion === undefined || host.coreVersion === own
        ? { text: 'installed', step: 'repair' }
        : { text: 'other', step: 'update' };
    case 'update_pending':
    case 'incompatible':
      return { text: state, step: 'stop' };
    case 'newer_on_host':
      return { text: state, step: 'here' };
  }
}
