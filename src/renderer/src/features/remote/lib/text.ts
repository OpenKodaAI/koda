import type { DeviceView } from '@/services';

export type DeviceScope = DeviceView['scopes'][number];
export const SCOPES: readonly DeviceScope[] = ['read', 'chat', 'approve', 'manage', 'observe'];
/** What a new device gets when nobody changes it (L24 §9). */
export const FIRST_SCOPES: readonly DeviceScope[] = ['read', 'chat'];
/** All that a device can do at a host (L24b §5.18.1). */
export const HOST_SCOPES: readonly DeviceScope[] = ['read', 'approve'];

/** Days until a device has to be paired again. Null: never. */
export type Lifetime = number | null;
const DAYS = [1, 7, 30, 90, 365];
/** Never first, then the usual choices with the one that is stored. */
export const lifetimes = (stored: Lifetime): Lifetime[] => [
  null,
  ...new Set([...DAYS, ...(stored === null ? [] : [stored])].sort((a, b) => a - b)),
];
