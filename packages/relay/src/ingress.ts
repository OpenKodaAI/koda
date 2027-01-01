import type { Clock } from './clock';
import { createDelivery, type Delivery, type Pending, type Reply } from './delivery';
import { createRate, type Rate } from './limits';
import { RELAY_LIMITS } from './protocol';

/**
 * The webhooks of one attached Core that wants them (L24 §5.8.1). A frame of a webhook goes out only
 * when the socket of the Core has nothing left to send. So a device waits for one of them at most.
 */

export interface IngressDeps {
  clock: Clock;
  send(text: string): void;
  /** Bytes that wait on the socket of the Core. */
  waiting(): number;
}
/** What the front does with an answer, and when it may read more of the body. */
export interface DeliveryEvents {
  reply(reply: Reply): void;
  more(): void;
}

export interface WebhookRequest {
  path: string;
  /** Null: too large. */
  headers: Record<string, string> | null;
  /** What it says about its body, or 0. */
  length: number;
}

const retry = (ms: number): Reply => ({
  status: 429,
  retryAfter: Math.max(1, Math.ceil(ms / 1_000)),
});

export function createIngress(deps: IngressDeps) {
  const { clock } = deps;
  const budget = createRate(clock, RELAY_LIMITS.ingressFramesPerSecond);
  const all = createRate(clock, RELAY_LIMITS.ingressPerRoomPerSecond);
  /** Undefined while the Core does not want webhooks. The keys are hashes. */
  let paths: Map<string, Rate> | undefined;
  /** In the order of their arrival. */
  const pending = new Map<number, Pending>();
  let lastId = 0;
  let cancel: (() => void) | undefined;
  let pumping = false;

  function pump(): void {
    if (pumping) return;
    pumping = true;
    cancel?.();
    cancel = undefined;
    for (;;) {
      const next = [...pending.values()].find((one) => one.ready());
      if (!next || deps.waiting() > 0) break;
      const wait = budget.wait();
      if (wait > 0) {
        cancel = clock.setTimer(wait, pump);
        break;
      }
      budget.take();
      deps.send(next.frame());
    }
    pumping = false;
  }

  return {
    set(hashes: readonly string[] | undefined): void {
      const before = paths;
      paths =
        hashes &&
        new Map(
          hashes.map((hash) => [
            hash,
            before?.get(hash) ?? createRate(clock, RELAY_LIMITS.ingressPerPathPerSecond),
          ]),
        );
    },
    open(
      { path, hash, headers, length }: WebhookRequest & { hash: string },
      events: DeliveryEvents,
    ): Delivery | Reply {
      const own = paths?.get(hash);
      if (!own) return { status: 404 };
      if (!headers) return { status: 431 };
      if (length > RELAY_LIMITS.ingressBodyBytes) return { status: 413 };
      const wait = Math.max(own.wait(), all.wait());
      if (wait > 0) return retry(wait);
      if (pending.size >= RELAY_LIMITS.ingressInFlight) return retry(0);
      own.take();
      all.take();
      const id = (lastId += 1);
      const { delivery, ...one } = createDelivery(
        id,
        { path, headers },
        {
          clock,
          pump,
          more: events.more,
          done(reply, started) {
            pending.delete(id);
            // The Core has parts of it, or works on it.
            if (started) deps.send(JSON.stringify({ type: 'ingress-cancel', ingressId: id }));
            if (reply) events.reply(reply);
          },
        },
      );
      pending.set(id, one);
      return delivery;
    },
    /** The Core answered. An answer that comes too late is no fault. */
    answer: (id: number, status: number) => pending.get(id)?.answer({ status }),
    pump,
    /** The Core is gone. It may have the request already: a vendor sends it again (L18 §4.3). */
    stop(): void {
      cancel?.();
      for (const one of [...pending.values()]) one.answer({ status: 503, retryAfter: 60 });
    },
  };
}
export type Ingress = ReturnType<typeof createIngress>;
