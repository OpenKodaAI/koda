import type { KodaErrorCode } from '../kernel';
import type { PairingState, RemoteServerState } from '@koda/contracts/views/remote';

/** The tables of L24 §4.1 and §4.2. Pure: a state and an event give the next state or a refusal. */

export type ServerEvent =
  'enable' | 'attached' | 'failed' | 'network' | 'disable' | 'closed' | 'cert_expired';

const SERVER: Record<RemoteServerState, Partial<Record<ServerEvent, RemoteServerState>>> = {
  off: { enable: 'starting' },
  starting: { attached: 'listening', failed: 'error', disable: 'off' },
  listening: {
    failed: 'error',
    network: 'starting',
    disable: 'stopping',
    cert_expired: 'error',
  },
  error: { enable: 'starting', network: 'starting', disable: 'off' },
  stopping: { closed: 'off' },
};

/** Undefined: nothing happens in this state. */
export const serverStep = (
  state: RemoteServerState,
  event: ServerEvent,
): RemoteServerState | undefined => SERVER[state][event];

export type PairingEvent =
  /** The hash of the token matched this pairing. `sameKey`: by the phone that claimed it before. */
  | { type: 'claim'; sameKey: boolean }
  | { type: 'approve' }
  | { type: 'reject' }
  | { type: 'elapse' }
  /** Another pairing starts, or the server stops. */
  | { type: 'replace' };

export type PairingStep =
  | { to: PairingState }
  /** The answer of before is given again: the phone lost it with its connection. */
  | { again: true }
  | { refused: Extract<KodaErrorCode, 'remote.pairing_invalid' | 'remote.pairing_expired'> };

const INVALID = { refused: 'remote.pairing_invalid' } as const;

export function pairingStep(state: PairingState, event: PairingEvent): PairingStep {
  const live = state === 'open' || state === 'claimed';
  switch (event.type) {
    case 'claim':
      if (state === 'open') return { to: 'claimed' };
      if (state === 'expired') return { refused: 'remote.pairing_expired' };
      return state === 'claimed' && event.sameKey ? { again: true } : INVALID;
    case 'approve':
      return state === 'claimed' ? { to: 'approved' } : INVALID;
    case 'reject':
      if (state === 'rejected') return { again: true };
      return live ? { to: 'rejected' } : INVALID;
    case 'elapse':
    case 'replace':
      return live ? { to: 'expired' } : { again: true };
  }
}

export const isFinal = (state: PairingState): boolean => state !== 'open' && state !== 'claimed';
