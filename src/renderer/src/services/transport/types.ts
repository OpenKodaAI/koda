import type { KodaClient } from '@koda/contracts/rpc';

/** Which transport a window uses (L30 §5.1). */
export type TransportKind = 'mock' | 'ipc' | 'ws';

/**
 * What the transport reports about its link to a Core. `open` carries the desktop `coreEpoch`
 * when the port message has one. `refused` ends the tries until somebody asks again: `unpaired`, a
 * device that has no access (L30 §4.1), `incompatible`, a Core of another contract, or
 * `unavailable`, a dev-attach endpoint that is not there.
 */
export type LinkEvent =
  | { type: 'open'; coreEpoch?: number }
  | { type: 'close' }
  | { type: 'refused'; reason: 'unpaired' | 'incompatible' | 'unavailable' };

/** One window's way to the Core. Calls made while no link is open wait for the next one. */
export interface Transport {
  readonly kind: TransportKind;
  readonly client: KodaClient;
  /** Listens for link events; the current state is not replayed. Returns an unsubscribe. */
  onLink(listener: (event: LinkEvent) => void): () => void;
  /** True while a link is open. */
  isOpen(): boolean;
  /** Asks for a new link now (ws: skip the backoff; ipc: `requestPort`). */
  reconnect(): void;
  dispose(): void;
}

/** Timers, injectable for tests (the renderer is not under the Core's determinism rule). */
export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  now(): number;
}

export const realTimers: Timers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

/** Small listener set used by transports and the data layer. */
export class Emitter<T> {
  private readonly listeners = new Set<(value: T) => void>();

  on(listener: (value: T) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(value: T): void {
    for (const listener of [...this.listeners]) listener(value);
  }
}
