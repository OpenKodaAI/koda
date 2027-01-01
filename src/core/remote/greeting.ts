import { NoiseError, Responder, type KeyPair, type RandomBytes, type Transport } from '@koda/noise';
import type { RefusedText } from '@koda/contracts/entities/remote';
import { createTokenBucket, type Clock } from '../kernel';
import { CLOSE } from './close-codes';
import type { ProvenPeer } from './pairing';
import type { RefusedWord, RemoteLink } from './ports';

/**
 * From a stranger to a channel (L24 §4.4, §5.5).
 *
 * A recorded first message is as good as a new one, so it shows a key but not that its owner is
 * there. The owner is known when the first encrypted message arrives (R4614). Until then the
 * connection stays a stranger: it has no place among the devices, no API and only five seconds.
 */

export const STRANGER_MS = 5_000;
/** Bytes that wait for a device that reads too slowly. Above it the device has to come back. */
export const WAITING_BYTES = 16 * 1024 * 1024;
/** What a phone without a device row may say in one text: a biometric key is the largest. */
const PAIRING_TEXT = 256 * 1024;
const INBOUND = { perSecond: 50, burst: 200 };

export type Admission =
  | { as: 'device'; deviceId: string }
  /** `claimed`: the phone that waits for the answer. The others may only claim. */
  | { as: 'pairing'; claimed: boolean }
  | { refused: 'unknown' | RefusedWord };

export interface Wire {
  /** False when the text is too large. Closes the connection of a peer that does not read. */
  send(text: Uint8Array): boolean;
  close(code: number, word?: RefusedWord): void;
  /** The phone claimed the pairing, so its time as a stranger ends. */
  known(): void;
}
export interface OpenChannel {
  receive(text: Uint8Array): void;
  /** Once, whoever ended it. */
  closed(code: number | null): void;
}
export interface GreetingDeps {
  clock: Clock;
  random: RandomBytes;
  keys: KeyPair;
  hello: { coreBuildId: string; contractVersion: string };
  /** False when the source is blocked and said too much already. */
  mayGreet(source: string | null): boolean;
  /** `origin`: the one that the handshake proved. */
  admit(key: Uint8Array, source: string | null, origin: string): Admission;
  failed(source: string | null, reason: string): void;
  /** A fault of Koda. The peer is closed, the Core goes on. */
  broke(error: unknown): void;
  /** The peer is there. Returns the channel, or the code to close with. */
  open(
    who: Exclude<Admission, { refused: unknown }>,
    peer: ProvenPeer,
    wire: Wire,
    link: RemoteLink,
  ): OpenChannel | number;
}

const PROLOGUE = 'koda-remote-v1';
export const prologueOf = (origin: string) => Buffer.from(PROLOGUE + origin, 'utf8');

export function greet(link: RemoteLink, deps: GreetingDeps): void {
  const { clock } = deps;
  const left = Math.max(0, link.openedAt + STRANGER_MS - clock.now());
  const cancel = clock.setTimer(left, () => end(CLOSE.auth));
  const bucket = createTokenBucket(clock, INBOUND);
  let ended = false;
  let counted = false;
  let transport: Transport | undefined;
  let key: Uint8Array | undefined;
  let channel: OpenChannel | undefined;

  function finish(code: number | null): void {
    if (ended) return;
    ended = true;
    cancel();
    transport?.wipe();
    channel?.closed(code);
  }
  /** The word is for the owner of the key, so it goes through the channel and not into the close. */
  function end(code: number, word?: RefusedWord): void {
    if (ended) return;
    if (word && transport) {
      const text: RefusedText = { refused: word };
      for (const message of transport.send(Buffer.from(JSON.stringify(text), 'utf8')))
        link.send(message);
    }
    link.close(code);
    finish(code);
  }
  /** Once for each connection. */
  function count(why: string): void {
    if (counted) return;
    counted = true;
    deps.failed(link.source, why);
  }
  function fail(why: string): void {
    if (ended) return;
    count(why);
    end(CLOSE.auth);
  }

  const wire: Wire = {
    close: end,
    known,
    send(text) {
      if (ended || !transport) return true;
      let messages: Uint8Array[];
      try {
        messages = transport.send(text);
      } catch (error) {
        if (error instanceof NoiseError && error.reason === 'size') return false;
        throw error;
      }
      for (const message of messages) link.send(message);
      if (link.bufferedAmount > WAITING_BYTES) end(CLOSE.slow);
      return true;
    },
  };

  function hello(message: Uint8Array): void {
    if (!deps.mayGreet(link.source)) return end(CLOSE.auth);
    const responder = new Responder({
      prologue: prologueOf(link.origin),
      staticKey: deps.keys,
      random: deps.random,
    });
    const { remotePublicKey } = responder.read(message);
    const who = deps.admit(remotePublicKey, link.source, link.origin);
    if ('refused' in who) {
      if (who.refused === 'unknown') return fail('unknown');
      // It gets the same answer as an active device: whoever recorded the message learns nothing.
      count(who.refused);
    }
    const stranger = 'as' in who && who.as === 'pairing' && !who.claimed;
    if (!stranger && link.named?.() === false) return finish(null);
    const answer = responder.write(Buffer.from(JSON.stringify(deps.hello), 'utf8'));
    key = remotePublicKey;
    transport = answer.transport;
    if ('as' in who && who.as === 'pairing') transport.limit({ textBytes: PAIRING_TEXT });
    link.send(answer.message);
  }
  /** The peer sent something that only the owner of the key can send. */
  function proven(at: Transport, publicKey: Uint8Array): void {
    // The answer of before is old: the user may have removed the device in between.
    const who = deps.admit(publicKey, link.source, link.origin);
    if ('refused' in who) {
      if (who.refused === 'unknown') return fail('unknown');
      count(who.refused);
      return end(CLOSE.auth, who.refused);
    }
    const peer = { key: publicKey, handshakeHash: at.handshakeHash, source: link.source };
    const opened = deps.open(who, peer, wire, link);
    if (typeof opened === 'number') return end(opened);
    channel = opened;
    if (who.as === 'device' || who.claimed) known();
  }
  function known(): void {
    cancel();
    link.verified?.();
  }

  link.onClose(() => finish(null));
  link.onMessage((message) => {
    if (ended) return;
    if (bucket('') !== null) return end(CLOSE.tooMany);
    try {
      if (!transport || !key) return hello(message);
      const text = transport.receive(message);
      if (!channel) proven(transport, key);
      if (text && !ended) channel?.receive(text);
    } catch (error) {
      if (!(error instanceof NoiseError)) {
        deps.broke(error);
        end(CLOSE.again);
      } else if (channel) end(error.reason === 'size' ? CLOSE.tooLarge : CLOSE.auth);
      else fail('handshake');
    }
  });
}
