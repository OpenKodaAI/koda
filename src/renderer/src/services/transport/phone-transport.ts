import type { KeyPair } from '@koda/noise';
import {
  openNoiseChannel,
  type ChannelOptions,
  type CoreHello,
  type RefusedWord,
} from './noise-channel';
import { createRetryingTransport, type RetryOptions } from './retrying-transport';
import type { Transport } from './types';

/** What a paired phone needs to come back (L24 §5.4). */
export interface PhoneAccess {
  key: KeyPair;
  coreKey: Uint8Array;
}
export interface PhoneTransportOptions
  extends RetryOptions, Pick<ChannelOptions, 'url' | 'origin' | 'openSocket'> {
  /** Undefined while the phone is not paired. */
  access(): Promise<PhoneAccess | undefined>;
  /**
   * Before the first call (L24 §6): `stay` when this shell fits the Core or no better one is there,
   * `leave` when the page loads again, `incompatible` when the two cannot talk.
   */
  greeted(hello: CoreHello): Promise<'stay' | 'leave' | 'incompatible'>;
  /** The Core took this phone's access away. */
  refused(word: RefusedWord): void | Promise<void>;
  /** The hash of the open connection, for a biometric key (R4751). */
  connected?(handshakeHash: Uint8Array): void;
}

/**
 * The transport of the phone's app (L30 §4.1). A close without a word from the Core says nothing
 * about the device: it comes back later and keeps its key (R4788).
 */
export function createPhoneTransport(options: PhoneTransportOptions): Transport {
  const { url, origin, openSocket, timers } = options;
  const socket = {
    ...{ url, origin },
    ...(openSocket ? { openSocket } : {}),
    ...(timers ? { timers } : {}),
  };
  return createRetryingTransport(({ open, ended }) => {
    let close: (() => void) | undefined;
    let closed = false;
    async function run(): Promise<void> {
      const access = await options.access();
      if (closed) return;
      if (!access) return ended('unpaired');
      // Not all of the options: `random` of the waits is another one than the one of the keys.
      const opening = openNoiseChannel({ ...socket, key: access.key, coreKey: access.coreKey });
      close = opening.close;
      const channel = await opening.ready;
      if ('code' in channel) return ended('again');
      const verdict = await options.greeted(channel.hello);
      if (verdict !== 'stay') {
        channel.close();
        // A page that leaves needs no other connection.
        if (verdict === 'incompatible') ended('incompatible');
        return;
      }
      options.connected?.(channel.handshakeHash);
      open(channel.link);
      const { refused } = await channel.ended;
      if (!refused) return ended('again');
      await options.refused(refused);
      ended('unpaired');
    }
    run().catch(() => ended('again'));
    return {
      close() {
        closed = true;
        close?.();
      },
    };
  }, options);
}
