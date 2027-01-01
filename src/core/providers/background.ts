import type { CancelTimer } from '../kernel';
import { seedBrandRows } from './connections';
import { providersChange, type ProvidersContext } from './context';
import { discoverLocal } from './discovery';
import { statusOf } from './status';
import { syncModels, targetOf } from './sync';
import { applyOpenRouterKey, resetDue } from './usage-windows';

/**
 * Boot and recurring work of the module (breakdown §2.5 step 5; not in safe mode, L01 §5.3):
 * seed the brand rows, one discovery probe, the OpenRouter `credits` poll (15 min, L04 §5.11), a
 * sync for connected connections not synced for 24 h (and every 24 h, §5.4), window resets due
 * (§4.3), and a resync after each catalogue refresh. Every timer is on the kernel clock.
 */

const POLL_MS = 15 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const RESET_CHECK_MS = 60_000;

/** OpenRouter connections whose default credential is a key and that are connected now. */
async function pollOpenRouter(ctx: ProvidersContext): Promise<void> {
  for (const row of ctx.store.connections()) {
    if (row.brand !== 'openrouter' || row.default_credential_id === null) continue;
    if (statusOf(ctx, row.id) !== 'connected') continue;
    const credentialId = row.default_credential_id;
    try {
      applyOpenRouterKey(ctx, credentialId, await ctx.net.openRouterKey(targetOf(ctx, row)));
    } catch (error) {
      ctx.logger.warn('openrouter usage not refreshed', { connectionId: row.id, error });
    }
  }
}

/**
 * Connected connections never synced or last synced more than `ageMs` ago. Each sync runs on its
 * own, so a server that never answers (bounded by the listing's 15 s) holds back no other.
 */
async function syncStale(ctx: ProvidersContext, ageMs: number): Promise<void> {
  const now = ctx.clock.now();
  const due = ctx.store
    .connections()
    .filter(
      (row) =>
        statusOf(ctx, row.id) === 'connected' &&
        (row.models_synced_at === null || now - row.models_synced_at >= ageMs),
    );
  await Promise.all(
    due.map(async (row) => {
      try {
        await syncModels(ctx, row.id, 'system');
      } catch (error) {
        ctx.logger.warn('model sync failed', { connectionId: row.id, error });
      }
    }),
  );
}

export function startBackground(ctx: ProvidersContext, options: { safeMode: boolean }) {
  const timers = new Set<CancelTimer>();
  const offs: (() => void)[] = [];
  let stopped = false;
  const every = (ms: number, fn: () => void) => {
    const arm = () => {
      const cancel = ctx.clock.setTimer(ms, () => {
        timers.delete(cancel);
        if (stopped) return;
        fn();
        arm();
      });
      timers.add(cancel);
    };
    arm();
  };

  // L03 AC 58: an unlock turns derived `vault.locked` credentials back; clients refetch.
  offs.push(
    ctx.secretInfo.onUnlocked(() => {
      if (!ctx.store.allCredentials().some((c) => c.secret_id !== null)) return;
      ctx.db.write((tx) => ctx.feed.append(tx, [providersChange()]));
    }),
  );
  if (!options.safeMode) {
    seedBrandRows(ctx);
    resetDue(ctx);
    ctx.background(() => discoverLocal(ctx));
    ctx.background(() => syncStale(ctx, DAY_MS));
    offs.push(ctx.catalogue.onRefreshed(() => ctx.background(() => syncStale(ctx, 0))));
    every(POLL_MS, () => ctx.background(() => pollOpenRouter(ctx)));
    every(DAY_MS, () => ctx.background(() => syncStale(ctx, DAY_MS)));
    every(RESET_CHECK_MS, () => resetDue(ctx));
  }
  return {
    pollOpenRouter: () => pollOpenRouter(ctx),
    stop(): void {
      stopped = true;
      for (const cancel of timers) cancel();
      timers.clear();
      for (const off of offs) off();
    },
  };
}
