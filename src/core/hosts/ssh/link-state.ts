import type { HostLinkState } from '@koda/contracts/views/hosts';
import type { LinkBlock } from '../record';

/** The state of one link, as the table of L24b §4.1 has it. No socket and no clock are here. */

export const LINK_EVENTS = [
  'need',
  'connected',
  'key-matches',
  'key-unknown',
  'key-mismatch',
  'trust',
  'auth-ok',
  'auth-rejected',
  'needs-user',
  'lost',
  'timer',
  'unused',
  'connect',
  'edited',
  'disconnect',
] as const;
export type LinkEvent = (typeof LINK_EVENTS)[number];

type Row = Partial<Record<LinkEvent, HostLinkState>>;
const down: Row = { edited: 'idle', disconnect: 'idle' };

/** What is not here changes nothing. */
export const LINK_TABLE: Readonly<Record<HostLinkState, Row>> = {
  idle: { ...down, need: 'connecting', connect: 'connecting' },
  connecting: { ...down, connected: 'verifying', 'needs-user': 'needs_user', lost: 'backoff' },
  verifying: {
    ...down,
    'key-matches': 'authenticating',
    'key-unknown': 'awaiting_trust',
    'key-mismatch': 'blocked',
    lost: 'backoff',
  },
  awaiting_trust: { ...down, trust: 'connecting' },
  authenticating: {
    ...down,
    'auth-ok': 'online',
    'auth-rejected': 'failed',
    'needs-user': 'needs_user',
    lost: 'backoff',
  },
  online: { ...down, lost: 'backoff', unused: 'idle' },
  backoff: { ...down, timer: 'connecting', connect: 'connecting' },
  blocked: { trust: 'connecting' },
  failed: { connect: 'connecting', edited: 'idle' },
  needs_user: { connect: 'connecting', edited: 'idle' },
};

export const nextState = (state: HostLinkState, event: LinkEvent): HostLinkState | undefined =>
  LINK_TABLE[state][event];

export const BLOCK_OF: Partial<Record<HostLinkState, LinkBlock>> = {
  failed: 'auth_failed',
  blocked: 'key_mismatch',
  needs_user: 'needs_user',
};
export const STATE_OF: Readonly<Record<LinkBlock, HostLinkState>> = {
  auth_failed: 'failed',
  key_mismatch: 'blocked',
  needs_user: 'needs_user',
};

const SECOND = 1_000;
/** L24b §5.11. After the last one, every five minutes. */
export const BACKOFF_MS = [1, 2, 4, 8, 16, 30, 60].map((seconds) => seconds * SECOND);
export const BACKOFF_LAST_MS = 300 * SECOND;

/** The wait before attempt `count` (from 0), up to a fifth shorter or longer. */
export function backoffMs(count: number, random: () => number): number {
  const base = BACKOFF_MS[count] ?? BACKOFF_LAST_MS;
  return Math.round(base * (0.8 + 0.4 * random()));
}

/** Attempts that still count as "connecting" for the interface (L24b §4.1). */
const PATIENT_ATTEMPTS = 5;

export function hostStatusOf(
  state: HostLinkState,
  attempts: number,
): 'online' | 'connecting' | 'offline' {
  if (state === 'online') return 'online';
  if (state === 'connecting' || state === 'verifying' || state === 'authenticating')
    return 'connecting';
  return state === 'backoff' && attempts <= PATIENT_ATTEMPTS ? 'connecting' : 'offline';
}
