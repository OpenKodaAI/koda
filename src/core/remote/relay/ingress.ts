import type { WebSocket } from 'ws';
import { RELAY_LIMITS, type CoreControl, type RelayControl } from 'koda-relay/protocol';
import type { Logger } from '../../kernel';
import type { RelayWebhooks } from '../ports';

/** Webhooks that come over the relay, put together again and given to L18 (L24 §5.8.1). */

/** What all of them may hold here before they are whole. A relay that sends more gets a 503. */
export const PENDING_BYTES = 32 * 1024 * 1024;

interface Coming {
  path: string;
  headers: Record<string, string>;
  parts: Buffer[];
  bytes: number;
}
type Frame = Extract<RelayControl, { type: 'ingress' }>;

export function createIngress(
  ws: Pick<WebSocket, 'send'>,
  deps: { webhooks: Pick<RelayWebhooks, 'receive'>; logger: Logger },
) {
  /** Undefined for one that was refused before it was whole. */
  const coming = new Map<number, Coming | undefined>();
  const working = new Set<number>();
  let lastId = 0;
  let bytes = 0;

  function answer(ingressId: number, status: number): void {
    const frame: CoreControl = { type: 'ingress-answer', ingressId, status };
    ws.send(JSON.stringify(frame));
  }
  function drop(id: number): void {
    bytes -= coming.get(id)?.bytes ?? 0;
    coming.delete(id);
  }
  async function hand(id: number, { path, headers, parts }: Coming): Promise<void> {
    working.add(id);
    let status = 500;
    try {
      status = await deps.webhooks.receive({ path, headers, body: Buffer.concat(parts) });
    } catch (error) {
      deps.logger.error('remote.relay_webhook_failed', { error });
    }
    if (working.delete(id)) answer(id, status);
  }

  return {
    /** False: the relay does not keep to the protocol. */
    receive({ ingressId: id, path, headers, bodyChunk, last }: Frame): boolean {
      if (!coming.has(id)) {
        if (id <= lastId || coming.size + working.size >= RELAY_LIMITS.ingressInFlight * 2)
          return false;
        lastId = id;
        coming.set(id, { path, headers, parts: [], bytes: 0 });
      }
      const one = coming.get(id);
      if (one) {
        const part = Buffer.from(bodyChunk, 'base64');
        one.parts.push(part);
        one.bytes += part.length;
        bytes += part.length;
        if (one.path !== path || one.bytes > RELAY_LIMITS.ingressBodyBytes) return false;
        if (bytes > PENDING_BYTES) {
          drop(id);
          answer(id, 503);
          // The rest of it is still on its way.
          if (!last) coming.set(id, undefined);
          return true;
        }
      }
      if (last) {
        drop(id);
        if (one) void hand(id, one);
      }
      return true;
    },
    /** Nobody waits for its answer any more. What L18 already took stays taken. */
    cancel(id: number): void {
      drop(id);
      working.delete(id);
    },
    stop(): void {
      coming.clear();
      working.clear();
    },
    get waiting() {
      return bytes;
    },
  };
}
