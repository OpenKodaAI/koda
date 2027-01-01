import { STREAM_LIMITS } from '@koda/contracts/rpc/feed';
import type { Principal } from '@koda/contracts/principal';
import type { ProcedurePath } from '@koda/contracts/rpc';
import { KodaError } from '../kernel';
import type { StreamHandle, StreamRegistry } from './ports';

/** `streams.ack` cursor → the numeric position the owner counts credit in. */
export type CursorPosition = (cursor: unknown) => number | undefined;

/** The feed's cursor is its `seq`; session streams install their own mapping (`mapCursor`). */
export const numericPosition: CursorPosition = (cursor) =>
  typeof cursor === 'number' && Number.isInteger(cursor) && cursor >= 0 ? cursor : undefined;

/**
 * The credit rule of L01 §5.7 (core6#3): the Core counts every item and byte sent after the last
 * cursor the client acknowledged, and never sends past `STREAM_LIMITS.bufferItems` items or
 * `bufferBytes` bytes unacknowledged. A `MessagePort` gives no backpressure signal, so this is
 * the buffer on both transports. Positions must grow with each item sent.
 */
export class CreditWindow {
  private unacked: { position: number; bytes: number }[] = [];
  private bytes = 0;
  private highest: number | undefined;
  private readonly listeners = new Set<() => void>();

  constructor(
    private position: CursorPosition = numericPosition,
    private readonly limits = {
      items: STREAM_LIMITS.bufferItems,
      bytes: STREAM_LIMITS.bufferBytes,
    },
  ) {}

  /** Items and bytes that may still be sent before the next acknowledgement. */
  room(): { items: number; bytes: number } {
    return {
      items: Math.max(0, this.limits.items - this.unacked.length),
      bytes: Math.max(0, this.limits.bytes - this.bytes),
    };
  }

  /**
   * The stream's owner names how its cursors map to positions (`sessions.events` acknowledges
   * `{ sessionId, seq }`, L06 §5.2); the feed keeps the numeric default.
   */
  mapCursor(position: CursorPosition): void {
    this.position = position;
  }

  exhausted(): boolean {
    const room = this.room();
    return room.items === 0 || room.bytes === 0;
  }

  sent(position: number, bytes: number): void {
    this.unacked.push({ position, bytes });
    this.bytes += bytes;
  }

  /** Applies `streams.ack`; false when the cursor is not one this window understands. */
  ack(cursor: unknown): boolean {
    const at = this.position(cursor);
    if (at === undefined) return false;
    this.highest = Math.max(this.highest ?? at, at);
    let drop = 0;
    while (drop < this.unacked.length && (this.unacked[drop]?.position ?? Infinity) <= at) {
      this.bytes -= this.unacked[drop]?.bytes ?? 0;
      drop += 1;
    }
    if (drop > 0) this.unacked = this.unacked.slice(drop);
    for (const listener of [...this.listeners]) listener();
    return true;
  }

  acked(): number | undefined {
    return this.highest;
  }

  /** Forgets everything unacknowledged (after `resync` or `lagged` the client starts over). */
  reset(): void {
    this.unacked = [];
    this.bytes = 0;
  }

  onAck(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

interface Entry {
  handle: StreamHandle;
  controller: AbortController;
}

/**
 * Open streams per client (L01 §5.7): at most `STREAM_LIMITS.maxStreamsPerClient`; the next one
 * fails `rpc.rate_limited` (`retryAfterMs` 1 000) and opens nothing. A stream subscribed with a
 * client-chosen `streamId` can be acknowledged and cancelled by that id, by the same client only.
 * Cancelling, closing the client or closing the registry aborts the stream's signal, which ends
 * its iterator.
 */
export function createStreamRegistry(
  limit: number = STREAM_LIMITS.maxStreamsPerClient,
): StreamRegistry {
  const clients = new Map<string, Set<Entry>>();
  let open = 0;

  const find = (clientId: string, streamId: string): Entry | undefined => {
    for (const entry of clients.get(clientId) ?? []) {
      if (entry.handle.streamId === streamId) return entry;
    }
    return undefined;
  };

  return {
    open(args: { principal: Principal; clientId: string; path: ProcedurePath; streamId?: string }) {
      const entries = clients.get(args.clientId) ?? new Set<Entry>();
      if (entries.size >= limit) {
        throw new KodaError('rpc.rate_limited', { params: { retryAfterMs: 1_000 } });
      }
      const streamId = args.streamId ?? null;
      if (streamId !== null && find(args.clientId, streamId)) {
        throw new KodaError('rpc.invalid_input', { detail: 'invalid: streamId (in use)' });
      }
      const controller = new AbortController();
      let released = false;
      const entry: Entry = {
        controller,
        handle: {
          streamId,
          path: args.path,
          signal: controller.signal,
          credit: new CreditWindow(),
          abort: () => controller.abort(new KodaError('rpc.cancelled')),
          release(reason = new KodaError('rpc.cancelled')) {
            if (released) return;
            released = true;
            entries.delete(entry);
            if (entries.size === 0) clients.delete(args.clientId);
            open -= 1;
            controller.abort(reason);
          },
        },
      };
      entries.add(entry);
      clients.set(args.clientId, entries);
      open += 1;
      return entry.handle;
    },
    ack(clientId, streamId, cursor) {
      const entry = find(clientId, streamId);
      if (!entry) throw new KodaError('rpc.not_found', { detail: 'stream' });
      if (!entry.handle.credit.ack(cursor)) {
        throw new KodaError('rpc.invalid_input', { detail: 'invalid: cursor' });
      }
    },
    cancel(clientId, streamId) {
      find(clientId, streamId)?.handle.release();
    },
    closeClient(clientId) {
      for (const entry of [...(clients.get(clientId) ?? [])]) entry.handle.release();
    },
    closeAll(reason) {
      for (const entries of [...clients.values()]) {
        for (const entry of [...entries]) entry.handle.release(reason);
      }
    },
    count: () => open,
  };
}
