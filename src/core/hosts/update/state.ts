import type { HostCoreState } from '@koda/contracts/views/hosts';

/**
 * What is known about the Core that Koda keeps on a host (L24b §4.3). Nothing here connects. The way
 * back to `none` is the registry's: it forgets everything of the host at once.
 */
export const CORE_EVENTS = [
  /** A person or the first message wants it there. */
  'install',
  /** Every step went well. */
  'done',
  /** A step of the first install failed. */
  'failed',
  /** The connection went away during the first install. */
  'cut',
  /** An update did not get there. The version before it goes on. */
  'kept',
  /** Another version runs there, and it has work. */
  'differs',
  /** The same, with another contract: this desktop can only stop its runs. */
  'incompatible',
  /** The way is free for this desktop's version. */
  'update',
  /** Its database is one of a later version than this desktop. */
  'newer',
  /** It runs this desktop's own version. */
  'same',
] as const;
export type CoreEvent = (typeof CORE_EVENTS)[number];

type Row = Partial<Record<CoreEvent, HostCoreState>>;

/** What another version leads to. It is the same from every state in which a Core is there. */
const found: Row = {
  differs: 'update_pending',
  incompatible: 'incompatible',
  update: 'installing',
  newer: 'newer_on_host',
  same: 'installed',
};

/** What is not here changes nothing. */
const CORE_TABLE: Readonly<Record<HostCoreState, Row>> = {
  none: { install: 'installing' },
  installing: {
    done: 'installed',
    failed: 'install_failed',
    cut: 'none',
    kept: 'installed',
    differs: 'update_pending',
    incompatible: 'incompatible',
    newer: 'newer_on_host',
  },
  install_failed: { install: 'installing' },
  installed: found,
  update_pending: { ...found, kept: 'installed' },
  incompatible: { ...found, kept: 'installed' },
  newer_on_host: { ...found, kept: 'installed' },
};

export const nextCoreState = (state: HostCoreState, event: CoreEvent): HostCoreState | undefined =>
  CORE_TABLE[state][event];
