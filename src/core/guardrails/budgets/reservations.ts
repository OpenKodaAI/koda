/**
 * The calls that are on their way to a vendor (L09 §5.13 "Calls at the same time", R5755). Each
 * counts as spent, in every budget it belongs to, from its check until its ledger row exists or it
 * ended without one. In memory only: a call dies with the Core that made it.
 */

/** Gives a reservation back, or keeps the part (0 to 1) of a call whose other parts are written. */
export type Settle = (left?: number) => void;

export interface Reserved {
  micro: number;
  /** Tokens of a model without a price, for `limit_tokens`. */
  tokens: number;
}
interface Entry extends Reserved {
  agentId: string | undefined;
  rootRunId: string | null;
}

export function createReservations() {
  const entries = new Set<Entry>();
  /** The first that waits is the first that looks again. */
  const waiting = new Set<() => void>();
  function wake(): void {
    const all = [...waiting];
    waiting.clear();
    for (const look of all) look();
  }
  function sum(counts: (entry: Entry) => boolean): Reserved {
    const total = { micro: 0, tokens: 0 };
    for (const entry of entries) {
      if (!counts(entry)) continue;
      total.micro += entry.micro;
      total.tokens += entry.tokens;
    }
    return total;
  }
  return {
    isEmpty: () => entries.size === 0,
    ofTree: (rootRunId: string | null) =>
      sum((entry) => rootRunId !== null && entry.rootRunId === rootRunId),
    ofAgent: (agentId: string | undefined) =>
      sum((entry) => agentId !== undefined && entry.agentId === agentId),
    all: () => sum(() => true),
    hold(entry: Entry): Settle {
      if (entry.micro <= 0 && entry.tokens <= 0) return () => undefined;
      const own = { ...entry };
      entries.add(own);
      return (left = 0) => {
        if (!entries.has(own)) return;
        own.micro = Math.min(own.micro, Math.ceil(entry.micro * left));
        own.tokens = Math.min(own.tokens, Math.ceil(entry.tokens * left));
        if (left <= 0) entries.delete(own);
        wake();
      };
    },
    /** A call ended or a limit changed. */
    wake,
    /** Resolves at the next change, or when the caller gives up. */
    changed(signal: AbortSignal | undefined): Promise<void> {
      return new Promise((resolve) => {
        const look = () => {
          waiting.delete(look);
          signal?.removeEventListener('abort', look);
          resolve();
        };
        if (signal?.aborted) return look();
        signal?.addEventListener('abort', look, { once: true });
        waiting.add(look);
      });
    },
  };
}
export type Reservations = ReturnType<typeof createReservations>;
