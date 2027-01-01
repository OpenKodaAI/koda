import type { Clock } from '../kernel';

/**
 * Per-connection in-flight limit with AIMD (L04 §5.10; M2 breakdown §3 D item 7): calls queue over
 * `max_in_flight` (default 4, 1–32); a 429 halves the limit for 60 s (further 429s inside those
 * 60 s do not cut again), after which it grows by 1 per
 * minute that saw a successful call, back to the configured maximum. Run admission
 * (`max_concurrent_runs`) is L06's (M3).
 */

export const AIMD = { cutMs: 60_000, growEveryMs: 60_000 } as const;

export interface Slot {
  /** Frees the slot; `rateLimited` = the call ended in a 429. */
  release(outcome?: { rateLimited?: boolean }): void;
}

export interface ConcurrencyLimiter {
  /** Waits for a slot of the connection; `maxInFlight` is the connection's configured value. */
  acquire(connectionId: string, maxInFlight: number, signal?: AbortSignal): Promise<Slot>;
  /** The connection's current limit (after any cut). */
  limit(connectionId: string): number | undefined;
  inFlight(connectionId: string): number;
}

interface State {
  max: number;
  limit: number;
  inFlight: number;
  cutUntil: number;
  lastGrowth: number;
  waiters: (() => void)[];
}

export function createConcurrencyLimiter(clock: Clock): ConcurrencyLimiter {
  const states = new Map<string, State>();

  function stateOf(id: string, max: number): State {
    const clamped = Math.min(32, Math.max(1, Math.floor(max)));
    let state = states.get(id);
    if (!state) {
      state = {
        max: clamped,
        limit: clamped,
        inFlight: 0,
        cutUntil: 0,
        lastGrowth: 0,
        waiters: [],
      };
      states.set(id, state);
    } else if (state.max !== clamped) {
      state.max = clamped;
      state.limit = Math.min(state.limit, clamped);
      if (clock.now() >= state.cutUntil) state.limit = clamped;
    }
    return state;
  }

  function wake(state: State): void {
    while (state.inFlight < state.limit && state.waiters.length > 0) {
      state.inFlight += 1;
      state.waiters.shift()?.();
    }
  }

  function release(state: State, rateLimited: boolean): void {
    state.inFlight = Math.max(0, state.inFlight - 1);
    const now = clock.now();
    if (rateLimited) {
      // The calls of one burst all see the same 429s: the window's first cut is the signal, the
      // rest would compound it (4 → 2 → 1) for one overload.
      if (now < state.cutUntil) {
        wake(state);
        return;
      }
      state.limit = Math.max(1, Math.floor(state.limit / 2));
      state.cutUntil = now + AIMD.cutMs;
      state.lastGrowth = state.cutUntil;
    } else if (now >= state.cutUntil && state.limit < state.max) {
      if (now - state.lastGrowth >= AIMD.growEveryMs) {
        state.limit += 1;
        state.lastGrowth = now;
      }
    }
    wake(state);
  }

  function slotFor(state: State): Slot {
    let done = false;
    return {
      release(outcome) {
        if (done) return;
        done = true;
        release(state, outcome?.rateLimited === true);
      },
    };
  }

  return {
    acquire(connectionId, maxInFlight, signal) {
      const state = stateOf(connectionId, maxInFlight);
      if (state.inFlight < state.limit && state.waiters.length === 0) {
        state.inFlight += 1;
        return Promise.resolve(slotFor(state));
      }
      return new Promise((resolve, reject) => {
        const go = () => {
          signal?.removeEventListener('abort', onAbort);
          resolve(slotFor(state));
        };
        const onAbort = () => {
          state.waiters = state.waiters.filter((w) => w !== go);
          reject(new DOMException('aborted', 'AbortError'));
        };
        if (signal?.aborted) return onAbort();
        signal?.addEventListener('abort', onAbort, { once: true });
        state.waiters.push(go);
      });
    },
    limit: (id) => states.get(id)?.limit,
    inFlight: (id) => states.get(id)?.inFlight ?? 0,
  };
}
