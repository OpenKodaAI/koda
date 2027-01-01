import { createORPCClient, type ClientLink } from '@orpc/client';
import type { KodaClient } from '@koda/contracts/rpc';
import { GuardedLink } from './guarded-link';
import { Emitter, realTimers, type LinkEvent, type Timers, type Transport } from './types';

/** Reconnect backoff of L30 §4.1: 0.5, 1, 2, 4, 8, 15 s (cap), ±20 % jitter. */
export const WS_BACKOFF_MS = [500, 1_000, 2_000, 4_000, 8_000, 15_000] as const;

export function backoffDelay(attempt: number, random: () => number): number {
  const base = WS_BACKOFF_MS[Math.min(attempt, WS_BACKOFF_MS.length - 1)] ?? 15_000;
  return Math.round(base * (0.8 + 0.4 * random()));
}

/** Why a connection is over: come back later, or a reason that only the person can change. */
export type DialEnd = 'again' | Extract<LinkEvent, { type: 'refused' }>['reason'];
export interface DialEvents {
  /** Calls may go out on this link. */
  open(link: ClientLink<Record<never, never>>): void;
  /** Once: the connection closed, or there never was one. */
  ended(how: DialEnd): void;
}
/** Makes one connection. `ended` comes after `close`, too. */
export type Dial = (events: DialEvents) => { close(): void };

export interface RetryOptions {
  timers?: Timers;
  random?: () => number;
  /** Subscribes to "the page became visible" (reconnect at once). */
  onVisible?: (listener: () => void) => () => void;
}

/**
 * The part that every WebSocket transport shares (L30 §4.1): one connection at a time, a new one
 * after each that broke, and none after a refusal until somebody asks.
 */
export function createRetryingTransport(dial: Dial, options: RetryOptions = {}): Transport {
  const timers = options.timers ?? realTimers;
  const random = options.random ?? Math.random;
  const link = new GuardedLink(timers);
  const events = new Emitter<LinkEvent>();
  let current: { close(): void } | undefined;
  let attempt = 0;
  let retryTimer: unknown;
  let stopped = false;

  function stopWaiting(): void {
    if (retryTimer !== undefined) timers.clearTimeout(retryTimer);
    retryTimer = undefined;
  }
  function schedule(): void {
    if (stopped || retryTimer !== undefined) return;
    retryTimer = timers.setTimeout(
      () => {
        retryTimer = undefined;
        connect();
      },
      backoffDelay(attempt, random),
    );
    attempt += 1;
  }
  function connect(): void {
    if (stopped || current) return;
    // The end can come before `dial` returns, and an old connection can speak after a new one.
    const mine = { close: () => {} };
    current = mine;
    const made = dial({
      open(next) {
        if (current !== mine) return;
        attempt = 0;
        link.attach(next);
        events.emit({ type: 'open' });
      },
      ended(how) {
        if (current !== mine) return;
        current = undefined;
        // A first try that found nobody is a drop, too (L30 §4.1).
        if (link.isOpen() || how === 'again') events.emit({ type: 'close' });
        link.detach();
        if (stopped) return;
        if (how === 'again') schedule();
        else events.emit({ type: 'refused', reason: how });
      },
    });
    mine.close = () => made.close();
  }
  function now(): void {
    stopWaiting();
    connect();
  }

  const stopVisible = options.onVisible?.(now);
  connect();

  return {
    kind: 'ws',
    client: createORPCClient(link) as KodaClient,
    onLink: (listener) => events.on(listener),
    isOpen: () => link.isOpen(),
    reconnect: now,
    dispose: () => {
      stopped = true;
      stopVisible?.();
      stopWaiting();
      current?.close();
      link.detach();
    },
  };
}

/** "The page became visible", for the browser. */
export function pageVisible(listener: () => void): () => void {
  const handler = () => {
    if (document.visibilityState === 'visible') listener();
  };
  document.addEventListener('visibilitychange', handler);
  return () => document.removeEventListener('visibilitychange', handler);
}
