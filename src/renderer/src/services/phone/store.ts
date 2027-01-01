import type { PairingState } from '@koda/contracts/views/remote';

/** `listed`: the person signed out, and the computer did not hear of it (R5427). */
export type UnpairedWhy = 'revoked' | 'listed' | 'unreadable' | 'storage';

/** What the phone's own screens show (L24 §9). The state of the connection is the data layer's. */
export type PhoneView =
  | { at: 'starting' }
  | { at: 'unpaired'; why?: UnpairedWhy }
  /** The key is kept: the computer can renew the access. */
  | { at: 'expired' }
  | { at: 'pairing'; pairing: PairingView }
  | { at: 'incompatible'; update: 'relay' | 'computer' | 'device' }
  | { at: 'app' };

export interface PairingView {
  state: 'connecting' | PairingState | 'failed';
  /** The digits that both screens show. */
  sas?: string;
  biometric: 'unavailable' | 'offered' | 'asking' | 'set';
  /** A code of the error catalogue. */
  error?: string;
}

/** The own row of this phone. It is known after the first unlocked connection. */
export interface OwnDevice {
  id: string;
  name: string;
  /** Null: the connection has no end. */
  expiresAt: string | null;
  confirmOnDevice: boolean;
  webauthnRegistered: boolean;
  canApprove: boolean;
  /** Absent in what an older version kept. The next connection reads the row again. */
  canChat?: boolean;
}

export interface PhoneState {
  view: PhoneView;
  own: OwnDevice | undefined;
}

export interface PhoneStore {
  get(): PhoneState;
  set(change: Partial<PhoneState>): void;
  subscribe(listener: () => void): () => void;
}

export function createPhoneStore(): PhoneStore {
  let state: PhoneState = { view: { at: 'starting' }, own: undefined };
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(change) {
      state = { ...state, ...change };
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
