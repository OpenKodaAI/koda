import type { PriceRule } from '@koda/contracts/entities/price';
import {
  USAGE_PURPOSES,
  USAGE_RUNTIMES,
  USAGE_SOURCES,
  type UsageEventInput,
} from '@koda/contracts/entities/usage';
import { seededRandom } from '../kernel';
import { usageEvent } from './testing';

/**
 * The generated ledger of L21 §5.10: every purpose, source and runtime, tiers, models without a
 * price, provider and runtime costs, estimated and clamped rows, CLI turns, two zones and their DST
 * days. Test-only.
 */

export const ROWS = 10_200;
const rnd = seededRandom(20261218);

function pick<T>(items: readonly T[]): T {
  const item = items[Math.floor(rnd() * items.length)];
  if (item === undefined) throw new Error('empty pick');
  return item;
}
const chance = (p: number) => rnd() < p;
const int = (max: number) => Math.floor(rnd() * (max + 1));

export const PRV = 'prv_01JT0000000000000000000PB1';
export const TIERED: PriceRule = {
  base: {
    input: 3_000_000,
    output: 15_000_000,
    cacheRead: 300_000,
    cacheWrite5m: 3_750_000,
    cacheWrite1h: 6_000_000,
  },
  tiers: [{ aboveTokens: 200_000, price: { input: 6_000_000, output: 22_500_000 } }],
  toolFees: { web_search: { perCallMicro: 10_000 }, code_execution: { perHourMicro: 50_000 } },
  currency: 'USD',
};
export const FLAT: PriceRule = {
  base: { input: 150_000, output: 600_000, imageIn: { perImageMicro: 765 }, audioIn: 2_500_000 },
  currency: 'USD',
};
export const MODELS = {
  tiered: `${PRV}:tiered`,
  flat: `${PRV}:flat`,
  unpriced: `${PRV}:unpriced`,
  device: 'device:bge-small',
} as const;

/** Two zones and both DST transitions of each (Lisbon: Mar 29, Oct 25; New York: Mar 8, Nov 1). */
const DST_DAYS = [
  Date.UTC(2026, 2, 29),
  Date.UTC(2026, 9, 25),
  Date.UTC(2026, 2, 8, 5),
  Date.UTC(2026, 10, 1, 4),
];
const SPAN_START = Date.UTC(2026, 1, 1);
const SPAN = Date.UTC(2026, 11, 1) - SPAN_START;

function counts(): UsageEventInput['usage'] {
  const input = chance(0.1) ? 200_000 + int(100_000) : int(20_000);
  return {
    inputTokens: chance(0.01) ? -int(10) : input,
    cacheReadTokens: chance(0.4) ? int(50_000) : 0,
    cacheWrite5mTokens: chance(0.2) ? int(5_000) : 0,
    cacheWrite1hTokens: chance(0.1) ? int(5_000) : 0,
    outputTokens: chance(0.01) ? 1.5 : int(4_000),
    reasoningTokens: int(500),
    audioInTokens: chance(0.05) ? int(100) : 0,
    imageCount: chance(0.05) ? int(3) : 0,
  };
}

export function generated(i: number): UsageEventInput {
  const purpose = USAGE_PURPOSES[i % USAGE_PURPOSES.length] ?? 'chat';
  const runtime = USAGE_RUNTIMES[i % USAGE_RUNTIMES.length] ?? 'native';
  const source =
    USAGE_SOURCES[Math.floor(i / USAGE_RUNTIMES.length) % USAGE_SOURCES.length] ?? 'api';
  const perTurn =
    runtime === 'claude-cli' ||
    runtime === 'codex' ||
    (runtime !== 'native' && runtime !== 'embedder' && chance(0.5));
  const device = runtime === 'embedder' && chance(0.5);
  const at = chance(0.15)
    ? pick(DST_DAYS) + int(4 * 3_600_000)
    : SPAN_START + Math.floor(rnd() * SPAN);
  const noUsage = chance(0.05);
  const status = noUsage && chance(0.5) ? 'aborted' : pick(['ok', 'ok', 'ok', 'error'] as const);
  const event = usageEvent({
    idempotencyKey: `run_gen${i % 97}:${i}:0:${runtime}:0`,
    purpose,
    runtime,
    source,
    startedAt: at - int(60_000),
    at,
    providerId: device ? null : PRV,
    credentialId:
      device || chance(0.1)
        ? null
        : pick(['crd_01JT0000000000000000000CB1', 'crd_01JT0000000000000000000CB2']),
    providerLabel: i < ROWS / 2 ? 'Work' : 'Work (renamed)',
    modelId: device
      ? MODELS.device
      : pick([MODELS.tiered, MODELS.tiered, MODELS.flat, MODELS.unpriced]),
    calls: perTurn ? null : 1,
    usage: noUsage ? null : counts(),
    status,
  });
  const agentId = chance(0.7)
    ? pick([
        'agt_01JT0000000000000000000AB1',
        'agt_01JT0000000000000000000AB2',
        'agt_01JT0000000000000000000AB3',
      ] as const)
    : undefined;
  const projectId = chance(0.4)
    ? pick(['rep_01JT0000000000000000000RB1', 'rep_01JT0000000000000000000RB2'])
    : undefined;
  const runId = chance(0.6) ? `run_gen${i % 211}` : undefined;
  const sessionId =
    runId && i % 5 > 0 ? `ses_01JT00000000000000000${String(i % 211).padStart(5, '0')}` : undefined;
  return {
    ...event,
    ...(agentId || projectId || runId
      ? {
          attribution: {
            ...(agentId ? { agentId } : {}),
            ...(projectId ? { projectId } : {}),
            ...(runId ? { runId, rootRunId: runId } : {}),
            ...(sessionId ? { sessionId } : {}),
          },
        }
      : {}),
    ...(chance(0.05) ? { providerCostMicro: int(50_000) } : {}),
    ...(runtime === 'claude-cli' && chance(0.5) ? { runtimeCostMicro: int(50_000) } : {}),
    ...(chance(0.03) ? { estimateReason: 'partial' as const } : {}),
    ...(chance(0.1)
      ? { toolFees: { web_search: int(3), code_execution_seconds: rnd() * 60 } }
      : {}),
    ...(chance(0.1) ? { fallbackHop: int(2) } : {}),
  };
}
