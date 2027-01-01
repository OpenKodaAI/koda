import { createHash } from 'node:crypto';
import { createAttached, type Attached } from './attached';
import type { Clock } from './clock';
import type { Delivery, Reply } from './delivery';
import type { DeliveryEvents, WebhookRequest } from './ingress';
import { createCrowd, createRate, type Rate } from './limits';
import type { Log } from './log';
import type { Pipe, PipeEvents } from './pipe';
import {
  RELAY_CLOSE,
  RELAY_LIMITS,
  RELAY_PROTOCOL,
  parseCoreControl,
  type RelayControl,
} from './protocol';

/** The rooms that the relay was started with (L24 §5.8). Nobody can make another one. */

/** Sockets on `/v1/core` that did not say anything yet. */
export const CORE_STRANGERS = 16;
const ATTACH_MS = 5_000;

interface Room {
  core: { pipe: Pipe; attached: Attached } | undefined;
  /** The answers "come back later" for webhooks while no Core is here. */
  readonly away: Rate;
}

export const roomIdOf = (roomKey: string): string =>
  createHash('sha256').update(roomKey).digest('base64url');
const hashOf = (path: string): string => createHash('sha256').update(path).digest('hex');

export function createRooms(deps: { clock: Clock; log: Log; allowed: readonly string[] }) {
  const { clock, log } = deps;
  const rooms = new Map<string, Room>(
    deps.allowed.map((id) => [
      id,
      { core: undefined, away: createRate(clock, RELAY_LIMITS.ingressPerRoomPerSecond) },
    ]),
  );
  const strangers = createCrowd(CORE_STRANGERS);

  function leave(room: Room, pipe: Pipe): void {
    if (room.core?.pipe !== pipe) return;
    const { attached } = room.core;
    room.core = undefined;
    log.count('core.ended');
    attached.end(RELAY_CLOSE.again);
  }

  function enter(pipe: Pipe, data: string | Uint8Array): { room: Room; attached: Attached } | null {
    const refuse = (code: number) => {
      log.count('core.refused');
      pipe.close(code);
      return null;
    };
    const frame = typeof data === 'string' ? parseCoreControl(data) : null;
    if (frame?.type !== 'attach' || frame.v !== RELAY_PROTOCOL) return refuse(RELAY_CLOSE.refused);
    const roomId = roomIdOf(frame.roomKey);
    const room = rooms.get(roomId);
    if (!room) return refuse(RELAY_CLOSE.room);
    const before = room.core?.pipe;
    if (before) {
      leave(room, before);
      before.close(RELAY_CLOSE.replaced);
    }
    const attached = createAttached({ clock, log, pipe }, (key) => roomIdOf(key) === roomId);
    attached.announce(frame);
    room.core = { pipe, attached };
    log.count('core.attached');
    const answer: RelayControl = { type: 'attached', v: RELAY_PROTOCOL, roomId };
    pipe.send(JSON.stringify(answer));
    return { room, attached };
  }

  return {
    has: (roomId: string) => rooms.has(roomId),
    isAttached: (roomId: string) => rooms.get(roomId)?.core !== undefined,
    /** A socket on `/v1/core`. Its first message has to prove a room. */
    core(pipe: Pipe, source: string): PipeEvents {
      let inside: ReturnType<typeof enter> = null;
      let over = false;
      const drop = (code: number) => {
        over = true;
        settle();
        pipe.close(code);
      };
      const giveBack = strangers.enter(source, () => drop(RELAY_CLOSE.tooMany));
      const cancel = clock.setTimer(ATTACH_MS, () => drop(RELAY_CLOSE.again));
      const settle = () => {
        giveBack();
        cancel();
      };
      return {
        message(data) {
          if (over) return;
          if (!inside) {
            settle();
            inside = enter(pipe, data);
            over = inside === null;
          } else if (inside.room.core?.pipe === pipe && !inside.attached.receive(data)) {
            over = true;
            leave(inside.room, pipe);
            pipe.close(RELAY_CLOSE.refused);
          }
        },
        closed() {
          over = true;
          settle();
          if (inside) leave(inside.room, pipe);
        },
      };
    },
    /** A socket of a device. Undefined when no Core is there to hear it. */
    device(roomId: string, pipe: Pipe, source: string): PipeEvents | undefined {
      const room = rooms.get(roomId);
      if (!room?.core) return undefined;
      const events = room.core.attached.streams.open(pipe, source);
      if (events) return events;
      const { pipe: core } = room.core;
      leave(room, core);
      core.close(RELAY_CLOSE.again);
      return undefined;
    },
    /**
     * Checks 2 to 5 of L24 §5.8.1, for a path that reads. Undefined: no answer at all, because too
     * many ask for a Core that is away.
     */
    deliver(
      roomId: string,
      request: WebhookRequest,
      events: DeliveryEvents,
    ): Delivery | Reply | undefined {
      const room = rooms.get(roomId);
      if (!room) return { status: 404 };
      if (room.core)
        return room.core.attached.ingress.open({ ...request, hash: hashOf(request.path) }, events);
      if (room.away.wait() > 0) return undefined;
      room.away.take();
      return { status: 503, retryAfter: 60 };
    },
    stop(): void {
      for (const room of rooms.values()) {
        const pipe = room.core?.pipe;
        if (!pipe) continue;
        leave(room, pipe);
        pipe.close(RELAY_CLOSE.again);
      }
    },
  };
}
export type Rooms = ReturnType<typeof createRooms>;
