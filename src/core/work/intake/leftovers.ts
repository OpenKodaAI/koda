import type { WriteTx } from '../../db';
import type { VendorHook, VendorHooks } from './hooks';
import type { EventIntakeDeps } from './ports';

/**
 * Webhooks that Koda made and whose removal the vendor did not confirm (L18 §5.16). The address
 * answers nobody any more, so the vendor is asked again until it says that they are gone.
 */

const KEY = 'intake.leftover_hooks';
const FIRST = 60_000;
const LONGEST = 6 * 3_600_000;
const KEPT = 30 * 24 * 3_600_000;

interface Leftover extends VendorHook {
  since: number;
  tries: number;
  nextAt: number;
}

export function createLeftovers(
  deps: Pick<EventIntakeDeps, 'db' | 'clock' | 'meta' | 'accounts'> & {
    hooks: Pick<VendorHooks, 'remove'>;
  },
) {
  const { db, clock, meta, accounts } = deps;
  const all = () => (meta.get(KEY) ?? []) as unknown as Leftover[];
  const keep = (tx: WriteTx, left: Leftover[]) =>
    meta.set(tx, KEY, left as unknown as Parameters<typeof meta.set>[2]);
  const others = (id: string) => all().filter((one) => one.id !== id);

  async function retry(hook: Leftover): Promise<void> {
    const gone = await deps.hooks.remove(hook);
    db.write((tx) => {
      const tries = hook.tries + 1;
      const nextAt = clock.now() + Math.min(LONGEST, FIRST * 2 ** tries);
      // The account can have left while the vendor was asked.
      if (all().some(({ id }) => id === hook.id))
        keep(tx, [...others(hook.id), ...(gone ? [] : [{ ...hook, tries, nextAt }])]);
    });
  }

  return {
    all: (): VendorHook[] => all(),
    add(tx: WriteTx, hook: VendorHook): void {
      const now = clock.now();
      keep(tx, [...others(hook.id), { ...hook, since: now, tries: 0, nextAt: now + FIRST }]);
    },
    /** Without its account nobody can ask the vendor. */
    forget(tx: WriteTx, accountId: string): void {
      keep(
        tx,
        all().filter((one) => one.accountId !== accountId),
      );
    },
    /** What is due now. True while something is left. */
    follow(call: (id: string, work: () => Promise<unknown>) => void): boolean {
      const now = clock.now();
      const left = all().filter(({ since }) => now - since < KEPT);
      if (left.length < all().length) db.write((tx) => keep(tx, left));
      for (const hook of left)
        if (hook.nextAt <= now && accounts.get(hook.accountId)?.status === 'connected')
          call(hook.id, () => retry(hook));
      return left.length > 0;
    },
  };
}

export type Leftovers = ReturnType<typeof createLeftovers>;
