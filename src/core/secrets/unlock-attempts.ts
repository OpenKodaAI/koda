import * as z from 'zod';
import type { KernelMeta, WriteTx } from '../db';
import { KodaError, type Clock } from '../kernel';

/**
 * Passphrase unlock attempts (L03 §5.1): 5 free, then a delay of 30 s doubling to 15 min
 * (`rpc.rate_limited`). The counter is the `kernel_meta` key `vault.unlockAttempts`, written with
 * each failure, so a restart does not reset the delay.
 */

export const FREE_ATTEMPTS = 5;
export const FIRST_DELAY_MS = 30_000;
export const MAX_DELAY_MS = 15 * 60_000;
const KEY = 'vault.unlockAttempts';

const StoredSchema = z.object({
  failures: z.number().int().min(0),
  nextAllowedAt: z.number().int().min(0),
});
type Stored = z.infer<typeof StoredSchema>;

export function delayAfter(failures: number): number {
  if (failures < FREE_ATTEMPTS) return 0;
  return Math.min(FIRST_DELAY_MS * 2 ** (failures - FREE_ATTEMPTS), MAX_DELAY_MS);
}

export function createUnlockAttempts(deps: { meta: KernelMeta; clock: Clock }) {
  const read = (): Stored => {
    const parsed = StoredSchema.safeParse(deps.meta.get(KEY));
    return parsed.success ? parsed.data : { failures: 0, nextAllowedAt: 0 };
  };
  return {
    failures: () => read().failures,
    /** Throws `rpc.rate_limited` while the delay runs. */
    check(): void {
      const wait = read().nextAllowedAt - deps.clock.now();
      if (wait > 0) throw new KodaError('rpc.rate_limited', { params: { retryAfterMs: wait } });
    },
    /** Records a failure; returns the consecutive count. */
    fail(tx: WriteTx): number {
      const failures = read().failures + 1;
      const delay = delayAfter(failures);
      deps.meta.set(tx, KEY, {
        failures,
        nextAllowedAt: delay > 0 ? deps.clock.now() + delay : 0,
      });
      return failures;
    },
    clear(tx: WriteTx): void {
      if (read().failures > 0) deps.meta.set(tx, KEY, { failures: 0, nextAllowedAt: 0 });
    },
  };
}

export type UnlockAttempts = ReturnType<typeof createUnlockAttempts>;
