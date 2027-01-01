import { createHash } from 'node:crypto';
import type { WebSocket } from 'ws';
import {
  RELAY_CLOSE,
  RELAY_LIMITS,
  RELAY_PROTOCOL,
  decodeStream,
  parseRelayControl,
  type CoreControl,
  type RelayControl,
  type StreamFrame,
} from 'koda-relay/protocol';
import type { Clock, Logger } from '../../kernel';
import type { RelayWebhooks, RemoteLink } from '../ports';
import { createIngress } from './ingress';
import { relayStream, type RelayStream } from './stream-link';

/**
 * One socket to the relay, from the proof of the room to its end (L24 §5.8). The relay is a stranger
 * too: it can end the connection, and it cannot make the Core keep more than the limits say.
 */

/** Until the relay said that the room is there. */
const ATTACH_MS = 10_000;
/** The relay has at most eight. The rest is for closes that are on their way. */
const MOST_STREAMS = 16;
/** How long the relay may take to answer a question whether it is there. */
export const NUDGE_MS = 5_000;
const GOODBYE_MS = 500;

export interface SessionDeps {
  clock: Clock;
  logger: Logger;
  roomKey: string;
  roomId: string;
  /** The origin of every link. */
  origin: string;
  webhooks: RelayWebhooks | undefined;
  accept(link: RemoteLink): void;
  attached(): void;
  /** Once. The code of the relay, or undefined when the connection was lost or made no sense. */
  ended(code: number | undefined): void;
}

const hashOf = (path: string) => createHash('sha256').update(path).digest('hex');

export function createSession(ws: WebSocket, deps: SessionDeps) {
  const { clock, webhooks } = deps;
  const streams = new Map<number, RelayStream>();
  const ingress = webhooks && createIngress(ws, { webhooks, logger: deps.logger });
  let state: 'proving' | 'attached' | 'ended' = 'proving';
  let lastId = 0;
  let heardAt = clock.now();
  /** Everything that came, pings too. */
  let heard = 0;
  let told: string | undefined;

  const say = (frame: CoreControl) => ws.send(JSON.stringify(frame));
  /** The hashes of the live paths, or undefined: this Core wants no webhooks here. */
  function wanted(): string[] | undefined {
    const paths = webhooks?.paths();
    if (!paths) return undefined;
    if (paths.length <= RELAY_LIMITS.ingressPaths) return paths.map(hashOf);
    deps.logger.warn('remote.relay_too_many_webhooks', { count: paths.length });
    return undefined;
  }
  function attach(hashes: string[] | undefined): void {
    told = hashes && hashes.join();
    say({
      type: 'attach',
      v: RELAY_PROTOCOL,
      roomKey: deps.roomKey,
      ...(hashes ? { ingress: true, ingressPaths: hashes } : {}),
    });
  }

  function finish(code: number | undefined): void {
    if (state === 'ended') return;
    state = 'ended';
    cancel();
    unwatch?.();
    ingress?.stop();
    for (const stream of [...streams.values()]) stream.closed();
    streams.clear();
    deps.ended(code);
  }
  /** What the relay sent makes no sense, or it says nothing any more. */
  function cut(why: string): void {
    if (state === 'ended') return;
    deps.logger.warn('remote.relay_cut', { why });
    ws.terminate();
    finish(undefined);
  }
  let cancel = clock.setTimer(ATTACH_MS, () => cut('no attachment'));
  function watch(): void {
    cancel = clock.setTimer(Math.max(1, heardAt + RELAY_LIMITS.idleMs - clock.now()), () => {
      if (clock.now() - heardAt >= RELAY_LIMITS.idleMs) cut('silence');
      else watch();
    });
  }

  function control(frame: RelayControl | null): boolean {
    if (state === 'proving') {
      if (frame?.type !== 'attached' || frame.v !== RELAY_PROTOCOL) return false;
      if (frame.roomId !== deps.roomId) return false;
      state = 'attached';
      cancel();
      watch();
      deps.attached();
      return true;
    }
    if (frame?.type === 'ingress') return ingress?.receive(frame) ?? false;
    if (frame?.type === 'ingress-cancel') {
      ingress?.cancel(frame.ingressId);
      return true;
    }
    return false;
  }
  function stream(frame: StreamFrame | null): boolean {
    if (!frame || state !== 'attached') return false;
    const { kind, streamId, payload } = frame;
    if (kind === 'data') streams.get(streamId)?.data(payload);
    else if (kind === 'close') {
      streams.get(streamId)?.closed();
      streams.delete(streamId);
    } else {
      if (streamId <= lastId || streams.size >= MOST_STREAMS) return false;
      lastId = streamId;
      const one = relayStream(ws, streamId, {
        origin: deps.origin,
        openedAt: clock.now(),
        left: () => void streams.delete(streamId),
      });
      streams.set(streamId, one);
      deps.accept(one.link);
    }
    return true;
  }

  const hear = () => {
    heard += 1;
    heardAt = clock.now();
  };
  ws.on('ping', hear);
  ws.on('pong', hear);
  ws.on('message', (data: Buffer, binary) => {
    if (state === 'ended') return;
    hear();
    const good = binary
      ? stream(decodeStream(data))
      : control(parseRelayControl(data.toString('utf8')));
    if (!good) cut('protocol');
  });
  ws.once('close', (code) => finish(code));
  /** L18 made or ended a path, or the user turned the switch. */
  const unwatch = webhooks?.onChanged(() => {
    const hashes = wanted();
    const now = hashes && hashes.join();
    if (state === 'ended' || now === told) return;
    if (hashes === undefined || told === undefined) return attach(hashes);
    told = now;
    say({ type: 'ingress-paths', ingressPaths: hashes });
  });
  attach(wanted());

  return {
    /** The computer has another network. A connection of the old one would look alive for a minute. */
    nudge(): void {
      if (state !== 'attached') return;
      const before = heard;
      ws.ping();
      cancel();
      cancel = clock.setTimer(NUDGE_MS, () => {
        if (heard === before) cut('silence');
        else watch();
      });
    },
    close(): void {
      if (state === 'ended') return;
      for (const one of [...streams.values()]) one.link.close(RELAY_CLOSE.again);
      ws.close(RELAY_CLOSE.done);
      ws.once(
        'close',
        clock.setTimer(GOODBYE_MS, () => ws.terminate()),
      );
      finish(RELAY_CLOSE.done);
    },
  };
}
export type Session = ReturnType<typeof createSession>;
