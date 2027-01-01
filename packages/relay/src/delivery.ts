import type { Clock } from './clock';
import { RELAY_LIMITS } from './protocol';

/** One webhook on its way to the Core. Never more of its body than two frames is kept. */

const { ingressChunkBytes: CHUNK, ingressBodyBytes: BODY } = RELAY_LIMITS;
/** What a frame with its headers may have. The other fields are shorter than the rest. */
const FRAME = 65_000;

export interface Reply {
  status: number;
  /** Seconds. */
  retryAfter?: number;
}
/** The end of the vendor. */
export interface Delivery {
  /** False: enough waits, and `more` says when there is room again. */
  push(bytes: Uint8Array): boolean;
  end(): void;
  /** The vendor hung up. */
  gone(): void;
}
/** The end of the Core. */
export interface Pending {
  ready(): boolean;
  frame(): string;
  answer(reply: Reply): void;
}

export function createDelivery(
  ingressId: number,
  request: { path: string; headers: Record<string, string> },
  deps: {
    clock: Clock;
    pump(): void;
    more(): void;
    /** `cancel`: the Core got a part and does not know that it is over. No reply: nobody waits. */
    done(reply: Reply | undefined, cancel: boolean): void;
  },
): Pending & { delivery: Delivery } {
  let headers = request.headers;
  /** Less in the first frame, which has the headers. */
  let room = Math.min(
    CHUNK,
    Math.floor(((FRAME - Buffer.byteLength(JSON.stringify(headers)) - 300) / 4) * 3),
  );
  let held = Buffer.alloc(0);
  let total = 0;
  let ended = false;
  let started = false;
  let over = false;

  function finish(reply: Reply | undefined, cancel: boolean): void {
    if (over) return;
    over = true;
    held = Buffer.alloc(0);
    stopClock();
    deps.done(reply, cancel);
  }
  const stopClock = deps.clock.setTimer(RELAY_LIMITS.ingressAnswerMs, () =>
    finish({ status: 504 }, started),
  );
  let last = false;

  return {
    ready: () => !over && !last && (ended || held.length >= room),
    frame() {
      const chunk = held.subarray(0, room);
      held = held.subarray(room);
      last = ended && held.length === 0;
      const text = JSON.stringify({
        type: 'ingress',
        ingressId,
        method: 'POST',
        path: request.path,
        headers,
        bodyChunk: chunk.toString('base64'),
        last,
      });
      started = true;
      headers = {};
      room = CHUNK;
      if (!ended && held.length < 2 * CHUNK) deps.more();
      return text;
    },
    answer: (reply) => finish(reply, false),
    delivery: {
      push(bytes) {
        if (over) return true;
        total += bytes.length;
        if (total > BODY) {
          finish({ status: 413 }, started);
          return true;
        }
        held = Buffer.concat([held, bytes]);
        deps.pump();
        return held.length < 2 * CHUNK;
      },
      end() {
        ended = true;
        deps.pump();
      },
      gone: () => finish(undefined, started),
    },
  };
}
