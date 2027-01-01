import type { DeviceView } from '@/services';

export type DeviceScope = DeviceView['scopes'][number];
export const SCOPES: readonly DeviceScope[] = ['read', 'chat', 'approve', 'manage', 'observe'];
/** What a new device gets when nobody changes it (L24 §9). */
export const FIRST_SCOPES: readonly DeviceScope[] = ['read', 'chat'];
/** All that a device can do at a host (L24b §5.18.1). */
export const HOST_SCOPES: readonly DeviceScope[] = ['read', 'approve'];

export const LIFETIMES = [1, 7, 30, 90, 365] as const;
/** The usual choices with the one that is stored. */
export const lifetimes = (stored: number) =>
  [...new Set<number>([...LIFETIMES, stored])].sort((a, b) => a - b);
