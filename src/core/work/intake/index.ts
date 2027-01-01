/** `core/work/intake`: events of connected apps, however they arrive (L18 §5.7). */
export { eventNames } from './catalog';
export { createEventIntake, type EventIntake } from './create';
export { KeySetSchema, type KeySet } from './google-jwt';
export { valueDigest } from './match';
export type { AdoptedEvents, EventHandOver, HandledEvent } from './hand-over';
export type { InstalledIntake, InstalledReceiver, TakenEvent } from './installed';
export type { VendorCall, VendorWrites } from './writes';
export type * from './ports';
