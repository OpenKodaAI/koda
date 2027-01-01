import { KodaError } from '@koda/contracts/errors';
import type { Resource } from '../use-resource';

/** `common.coming_soon` marker: the detail of a read that no procedure serves yet (L30 §5.3). */
export const LEGACY_UNAVAILABLE = 'legacy-unavailable';

/** True for the rejection of a read that has no Core procedure yet. */
export function isLegacyUnavailable(error: unknown): boolean {
  return error instanceof KodaError && error.detail === LEGACY_UNAVAILABLE;
}

/**
 * True when any of the resources is a read the Core does not serve yet. The desktop and the PWA
 * serve no fixture, so such a screen shows "Coming soon" (the `ComingSoon` primitive) instead of a
 * spinner that never ends or an error.
 */
export function isUnavailable(...resources: Array<Resource<unknown> | undefined>): boolean {
  return resources.some(
    (resource) => resource?.status === 'error' && isLegacyUnavailable(resource.error),
  );
}
