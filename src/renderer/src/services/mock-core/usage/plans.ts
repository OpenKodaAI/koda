import type { ProviderLimits, ProviderUsageRow } from '@koda/contracts/entities/reports';
import { fixtureId } from '../kernel';
import type { MockState } from '../state';
import { monthStart, type Period } from './periods';

/** Subscriptions and limits as the ledger of the Core reports them (L21 §4.2, §5.9.3). */

/** The part of each calendar month in the period, added up. */
function monthsIn({ from, to }: Period): number {
  let months = 0;
  for (let start = monthStart(from); start < to; start = monthStart(start, 1)) {
    const end = monthStart(start, 1);
    months += (Math.min(to, end) - Math.max(from, start)) / (end - start);
  }
  return months;
}

export function planOf(
  state: MockState,
  connectionId: string,
  period: Period,
): ProviderUsageRow['plan'] {
  const plans = state.providers.credentialsOf(connectionId).flatMap((row) => row.plan ?? []);
  if (plans.length === 0) return undefined;
  const prices = plans.flatMap(({ monthlyUsd }) => monthlyUsd ?? []);
  const monthlyUsd = prices.length > 0 ? prices.reduce((sum, price) => sum + price, 0) : null;
  const usage = state.providers.connections.find((row) => row.id === connectionId)?.usage ?? [];
  const [fullest] = usage
    .filter((window) => window.used !== null)
    .sort((a, b) => (b.used ?? 0) - (a.used ?? 0));
  return {
    name: plans.map((plan) => plan.name).join(' + '),
    monthlyUsd,
    costUsd: monthlyUsd === null ? null : Math.round(monthlyUsd * monthsIn(period) * 1e6) / 1e6,
    used: fullest?.used ?? null,
    ...(fullest ? { limitLabel: fullest.label } : {}),
  };
}

type Rule = ProviderLimits['rule'];
const DEFAULT_RULE: Rule = { enabled: true, threshold: 0.8 };
/** How full each past period of the demo subscription was, oldest first. */
const PAST: Record<string, number[]> = {
  '5h': [0.31, 0.64, 0.22, 0.48, 0.71, 0.36, 0.55],
  week: [0.52, 0.61, 0.58, 0.74, 0.69, 0.63, 0.77],
  'opus-week': [0.7, 0.82, 0.76, 0.91, 0.88, 0.79, 0.93],
};

export class MockLimits {
  private readonly rules = new Map<string, Rule>();
  constructor(private readonly state: MockState) {}

  rule(providerId: string): Rule {
    return this.rules.get(providerId) ?? DEFAULT_RULE;
  }
  setRule(providerId: string, change: Partial<Rule>): Rule {
    const rule = { ...this.rule(providerId), ...change };
    this.rules.set(providerId, rule);
    return rule;
  }
  list(): ProviderLimits[] {
    return this.state.providers.connections.map((connection) => ({
      providerId: connection.id,
      windows: connection.usage.map((window) => ({ ...window })),
      history: Object.fromEntries(
        connection.usage.map(({ id }) => [
          id,
          connection.id === fixtureId('prv', 'anthropic') ? (PAST[id] ?? []) : [],
        ]),
      ),
      rule: this.rule(connection.id),
    }));
  }
}
