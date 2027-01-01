import type { BudgetsService, CapsOf } from '../../guardrails';
import { createEnvelope } from '../../host-side/autonomy';
import { instantsOf, localBucket, resolveZone } from '../../usage';
import { settingOf } from './setting-of';
import type { Kernel } from './types';

/** The limits of a host that runs on its own (L24b §5.33.7). */

/** When a day (`YYYY-MM-DD`) or a month (`YYYY-MM`) begins in a time zone. */
export function periodStart(): (period: string, zone: string) => number {
  const known = new Map<string, number>();
  return (period, zone) => {
    const key = `${period} ${zone}`;
    let from = known.get(key);
    if (from === undefined) {
      if (known.size >= 8) known.clear();
      from = instantsOf(period, zone).from;
      known.set(key, from);
    }
    return from;
  };
}

/** The amounts of a run on a host: what came with it, or the share of the runs it starts itself. */
export function hostLimits(k: Pick<Kernel, 'db' | 'clock' | 'settings'>, given: CapsOf) {
  const begins = periodStart();
  const since =
    (length: 7 | 10) =>
    (at: number): number => {
      const zone = resolveZone(settingOf(k, 'timezone'), k.clock.zone());
      return begins(localBucket(at, zone).bucket.slice(0, length), zone);
    };
  const envelope = createEnvelope(k.db, {
    ...{ now: () => k.clock.now(), day: since(10), month: since(7) },
  });
  return {
    capsOf(rootRunId: string, agentId?: string): ReturnType<CapsOf> {
      const caps = given(rootRunId);
      const periods = caps && envelope.of(rootRunId, agentId);
      return periods ? { ...caps, periods } : caps;
    },
    /** What waited goes on when the new share has room for it. */
    raised(budgets: Pick<BudgetsService, 'raised'>): void {
      for (const runId of envelope.held()) budgets.raised(runId);
    },
  };
}
