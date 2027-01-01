import { LINK_LIMITS } from '@koda/contracts/link/shared';
import { KodaError, type CancelTimer, type Clock } from '../../kernel';

/**
 * The values that the desktop sends for a field of a page here (L24b §5.20, L23 §5.11). A value is
 * taken only for a call that is waiting for it, only once, and it is gone 30 seconds after it came,
 * by the clock of this host. It is in the memory of this process and nowhere else.
 */

export interface SentFill {
  ref: string;
  value: string;
  ttlMs?: number | undefined;
  fillCallId?: string | undefined;
}
/** One call that waits. */
export interface AwaitedFill {
  /** The value, one time. Undefined when none came, or when its time is over. */
  take(): string | undefined;
  /** Whatever happened, nothing of the call stays. */
  end(): void;
}

interface Waiting {
  runId: string;
  ref: string;
  bytes?: Buffer;
  /** One came. A second one with the same name is refused, also when the first is used up. */
  came: boolean;
  cancel?: CancelTimer;
}

export function createFillStore({ clock }: { clock: Clock }) {
  const waiting = new Map<string, Waiting>();

  function wipe(entry: Waiting): void {
    entry.cancel?.();
    entry.bytes?.fill(0);
    delete entry.bytes;
  }

  return {
    /** Before the desktop is asked, because the value comes before its answer. */
    expect(callId: string, { runId, ref }: { runId: string; ref: string }): AwaitedFill {
      if (waiting.has(callId)) throw new KodaError('rpc.forbidden');
      const entry: Waiting = { runId, ref, came: false };
      waiting.set(callId, entry);
      return {
        take() {
          const value = entry.bytes?.toString('utf8');
          wipe(entry);
          return value;
        },
        end() {
          wipe(entry);
          waiting.delete(callId);
        },
      };
    },
    /** `hostlink.runs.credentials` with `vault-fill`. One that nobody asked for is not kept. */
    accept(runId: string, sent: readonly SentFill[]): void {
      const found = sent.map(({ ref, fillCallId = '' }) => {
        const entry = waiting.get(fillCallId);
        const asked = entry?.runId === runId && entry.ref === ref && !entry.came;
        if (!asked) throw new KodaError('rpc.forbidden');
        return entry;
      });
      if (new Set(found).size !== found.length) throw new KodaError('rpc.forbidden');
      sent.forEach(({ value, ttlMs = LINK_LIMITS.fillTtlMs }, at) => {
        const entry = found[at];
        if (!entry) return;
        entry.came = true;
        entry.bytes = Buffer.from(value, 'utf8');
        const life = Math.min(ttlMs, LINK_LIMITS.fillTtlMs);
        entry.cancel = clock.setTimer(life, () => wipe(entry));
      });
    },
    close(): void {
      for (const entry of waiting.values()) wipe(entry);
      waiting.clear();
    },
  };
}
export type FillStore = ReturnType<typeof createFillStore>;
