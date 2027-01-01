import type { ClientLink } from '@orpc/client';
import { RPCLink } from '@orpc/client/websocket';
import type { RefusedText } from '@koda/contracts/entities/remote';
import { REFUSED_WORDS } from '@koda/contracts/remote-meta';
import { Initiator, type KeyPair, type RandomBytes, type Transport } from '@koda/noise';
import { realTimers, type Timers } from './types';

/**
 * The phone's end of the encrypted channel (L24 §5.5): the handshake over one WebSocket, then a
 * link for the API client whose texts all go through it.
 */

export type RefusedWord = RefusedText['refused'];
/** What the Core says about itself in the handshake, before any call. */
export interface CoreHello {
  coreBuildId: string;
  contractVersion: string;
}
export interface ChannelEnd {
  /** 1006 when the browser knows no better. */
  code: number;
  /** Only the Core can say it, because it came through the channel. */
  refused?: RefusedWord;
}
export interface NoiseChannel {
  hello: CoreHello;
  /** The same on both ends and in no other connection. */
  handshakeHash: Uint8Array;
  link: ClientLink<Record<never, never>>;
  ended: Promise<ChannelEnd>;
  close(): void;
}
export interface ChannelOptions {
  url: string;
  /** The one of the pairing. Over a relay it has the path of the room. */
  origin: string;
  key: KeyPair;
  coreKey: Uint8Array;
  openSocket?: (url: string) => WebSocket;
  random?: RandomBytes;
  timers?: Timers;
}

/** L30 §4.1: a Core says something at least every 15 s, so this long a silence is a dead line. */
export const SILENCE_MS = 45_000;
const PROLOGUE = 'koda-remote-v1';
const text = { to: new TextEncoder(), from: new TextDecoder('utf-8', { fatal: true }) };

export const pageRandom: RandomBytes = (size) => crypto.getRandomValues(new Uint8Array(size));

function helloOf(payload: Uint8Array): CoreHello {
  const value: unknown = JSON.parse(text.from.decode(payload));
  const { coreBuildId, contractVersion } = (value ?? {}) as Partial<Record<string, unknown>>;
  if (typeof coreBuildId !== 'string' || typeof contractVersion !== 'string')
    throw new Error('hello');
  return { coreBuildId, contractVersion };
}

/** The API client throws on this text, so it never gets there. Not every text of it is JSON. */
export function refusedWordOf(message: string): RefusedWord | undefined {
  if (!message.startsWith('{"refused":')) return undefined;
  const value = JSON.parse(message) as Record<string, unknown>;
  return REFUSED_WORDS.find((word) => word === value['refused']);
}

/** Resolves with the channel, or with the end of a connection that never became one. */
export function openNoiseChannel(options: ChannelOptions): {
  ready: Promise<NoiseChannel | ChannelEnd>;
  close(): void;
} {
  const { origin, key, coreKey, random = pageRandom, timers = realTimers } = options;
  const socket = (options.openSocket ?? ((url: string) => new WebSocket(url)))(options.url);
  socket.binaryType = 'arraybuffer';
  const initiator = new Initiator(
    { prologue: text.to.encode(PROLOGUE + origin), staticKey: key, random },
    coreKey,
  );
  let finish!: (how: ChannelEnd) => void;
  const ended = new Promise<ChannelEnd>((resolve) => (finish = resolve));
  let begin!: (channel: NoiseChannel) => void;
  const opened = new Promise<NoiseChannel>((resolve) => (begin = resolve));
  let transport: Transport | undefined;
  let refused: RefusedWord | undefined;
  let quiet: unknown;
  let over = false;

  /** What the API client takes for a WebSocket. */
  const inner = Object.assign(new EventTarget(), {
    readyState: WebSocket.OPEN as number,
    send(data: string) {
      if (over || !transport) return;
      for (const message of transport.send(text.to.encode(data)))
        socket.send(message as Uint8Array<ArrayBuffer>);
    },
  });

  function end(code: number): void {
    if (over) return;
    over = true;
    timers.clearTimeout(quiet);
    transport?.wipe();
    inner.readyState = WebSocket.CLOSED;
    inner.dispatchEvent(new Event('close'));
    finish({ code, ...(refused ? { refused } : {}) });
    // The browser reports the close of a dead line late, and nobody waits for it here.
    if (socket.readyState < WebSocket.CLOSING) socket.close();
  }
  function heard(): void {
    timers.clearTimeout(quiet);
    quiet = timers.setTimeout(() => end(1006), SILENCE_MS);
  }
  function take(message: Uint8Array): void {
    if (!transport) {
      const answer = initiator.read(message);
      transport = answer.transport;
      const { handshakeHash } = transport;
      begin({
        hello: helloOf(answer.payload),
        handshakeHash,
        link: new RPCLink({ websocket: inner as unknown as WebSocket }),
        ended,
        close: () => end(1000),
      });
      return;
    }
    const plain = transport.receive(message);
    if (!plain) return;
    const data = text.from.decode(plain);
    const word = refusedWordOf(data);
    if (word) refused = word;
    else inner.dispatchEvent(new MessageEvent('message', { data }));
  }

  heard();
  socket.addEventListener('open', () => {
    if (!over) socket.send(initiator.write() as Uint8Array<ArrayBuffer>);
  });
  socket.addEventListener('message', ({ data }: MessageEvent<unknown>) => {
    if (over) return;
    heard();
    try {
      if (!(data instanceof ArrayBuffer)) throw new Error('text frame');
      take(new Uint8Array(data));
    } catch {
      // It was changed on the way or is not from this Core. Nothing after it can be read.
      end(1006);
    }
  });
  socket.addEventListener('close', ({ code }) => end(code));

  return { ready: Promise.race([opened, ended]), close: () => end(1000) };
}
