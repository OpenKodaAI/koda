import { UsageEventInputSchema, type UsageEventInput } from '@koda/contracts/entities/usage';
import { isId } from '@koda/contracts/ids';
import { MirroredUsageRowSchema, type MirroredUsageRow } from '@koda/contracts/link/usage';
import { publishEvent, type EventPublisher, type WriteTx } from '../db';
import type { Clock, Logger } from '../kernel';
import { localBucket } from './buckets';
import { resolveCost, type RowCost } from './cost';
import { normaliseUsage } from './normalize';
import type { MirroredRun, MirrorSources, PriceRules, UsageLedger } from './ports';
import type { LedgerWriter } from './recorder';
import type { LedgerRow, UsageMirrorFlag } from './store';

/**
 * The ledger of a host, copied (L21 §5.12). The host says what was used. Who it was for, who pays,
 * and what it costs by the price list are this desktop's own values, so a host that lies cannot
 * charge another agent or call a paid model free without a mark on the row.
 */

export interface MirrorDeps {
  clock: Clock;
  logger: Logger;
  priceRules: PriceRules;
  mirrored?: MirrorSources;
  publisher?: EventPublisher;
  writer: LedgerWriter;
  zone(): string;
}

/** Whichever of the two is wider (rule 3). */
const BAND_SHARE = 0.25;
const BAND_MICRO = 10_000;

const MAX_HOP = 2;

const given = <T>(value: T | null): T | undefined => value ?? undefined;

export function createMirror(deps: MirrorDeps): UsageLedger['mirror'] {
  const { clock, logger, priceRules, mirrored: sources } = deps;

  /** The row as this desktop would have reported the same call. */
  function eventOf(row: MirroredUsageRow, run: MirroredRun): UsageEventInput {
    const model = run.modelIds.has(row.modelId)
      ? sources?.model(row.modelId, row.credentialId)
      : undefined;
    // The clock of the host may be wrong. A call is not older than its run and not from tomorrow.
    const at = Math.min(Math.max(row.at, run.since), clock.now());
    const cost =
      row.costMicro === null
        ? {}
        : row.costSource === 'provider'
          ? { providerCostMicro: row.costMicro }
          : row.costSource === 'runtime'
            ? { runtimeCostMicro: row.costMicro }
            : {};
    return UsageEventInputSchema.parse({
      ...{ at, startedAt: Math.min(Math.max(row.startedAt, run.since), at) },
      ...{ idempotencyKey: row.idempotencyKey, purpose: row.purpose },
      runtime: run.external ? row.runtime : 'native',
      source: model?.source ?? row.source,
      ...{ providerId: model?.providerId ?? row.providerId },
      credentialId: model ? model.credentialId : row.credentialId,
      providerBrand: model?.providerBrand ?? row.providerBrand,
      providerLabel: (model?.providerLabel ?? row.providerLabel).slice(0, 80),
      ...{ modelId: row.modelId, modelSlug: model?.modelSlug ?? row.modelSlug },
      modelLabel: (model?.modelLabel ?? row.modelLabel).slice(0, 200),
      attribution: {
        ...(run.agentId && isId('agt', run.agentId) ? { agentId: run.agentId } : {}),
        ...{ conversationId: run.conversationId, sessionId: run.sessionId, runId: row.runId },
        ...{ stepId: given(row.stepId), parentRunId: given(run.parentRunId) },
        ...{ rootRunId: run.rootRunId, taskId: given(run.taskId) },
        ...{ automationId: given(run.automationId), projectId: given(run.projectId) },
        automationRunId: given(run.automationRunId),
      },
      calls: row.calls,
      usage: {
        ...{ inputTokens: row.inputTokens, outputTokens: row.outputTokens },
        ...{ cacheReadTokens: row.cacheReadTokens, reasoningTokens: row.reasoningTokens },
        cacheWrite5mTokens: row.cacheWrite5mTokens,
        cacheWrite1hTokens: row.cacheWrite1hTokens,
        ...{ audioInTokens: row.audioInTokens, audioOutTokens: row.audioOutTokens },
        imageCount: row.imageCount,
      },
      ...{ toolFees: row.toolFees, ...cost },
      ...(row.estimated ? { estimateReason: row.estimateReason ?? 'no-usage' } : {}),
      // A local chain has two hops at most. More of them are still "not the first model".
      fallbackHop: Math.min(row.fallbackHop, MAX_HOP),
      ...{ status: row.status, errorCode: given(row.errorCode) },
      ...{ latencyMs: given(row.latencyMs), ttftMs: given(row.ttftMs) },
    });
  }

  /** Rule 3: the cost that counts here, and whether the one of the provider is out of range. */
  function costOf(
    row: MirroredUsageRow,
    event: UsageEventInput,
    { counts, toolFees }: Pick<LedgerRow, 'counts' | 'toolFees'>,
  ): { cost: RowCost; mismatch: boolean } {
    const { priceRuleId: id, priceRuleVersion: version, modelId } = row;
    const rule = () =>
      (id !== null && version !== null ? sources?.rule(modelId, id, version) : null) ??
      priceRules.priceRuleAt(modelId, event.startedAt);
    // Zeros that the host could not price are counts that it does not know.
    const unknown = row.costSource === 'none' && Object.values(counts).every((n) => n === 0);
    const base = { source: event.source, counts: unknown ? null : counts, toolFees, rule };
    const { providerCostMicro: billed, runtimeCostMicro } = event;
    const own = resolveCost({ ...base, runtimeCostMicro }).costMicro;
    const cost = resolveCost({ ...base, providerCostMicro: billed, runtimeCostMicro });
    const mismatch =
      billed !== undefined &&
      own !== null &&
      Math.abs(billed - own) > Math.max(own * BAND_SHARE, BAND_MICRO);
    return { cost, mismatch };
  }

  function store(tx: WriteTx, hostId: string, row: MirroredUsageRow, run: MirroredRun): boolean {
    const event = eventOf(row, run);
    const usage = normaliseUsage(event, undefined);
    const counts = usage.counts;
    if (!counts) return false;
    const { cost, mismatch } = costOf(row, event, { counts, toolFees: usage.toolFees });
    const flag: UsageMirrorFlag | null = !run.modelIds.has(row.modelId)
      ? 'model_not_in_bundle'
      : mismatch
        ? 'cost_mismatch'
        : null;
    const inserted = deps.writer.insert(tx, {
      id: row.id,
      event: {
        ...event,
        // A host never owns the name of a row of this desktop (rule 3).
        idempotencyKey: `host:${hostId}:${row.idempotencyKey}`,
        attribution: { ...event.attribution, hostId },
      },
      ...{ counts, toolFees: usage.toolFees, cost },
      ...{ estimated: row.estimated, estimateReason: usage.estimateReason },
      local: localBucket(event.at, deps.zone()),
      mirrored: { flag },
    });
    if (inserted && flag && deps.publisher)
      publishEvent(
        deps.publisher,
        tx,
        'usage.mirror_flagged',
        'system',
        {
          ...{ hostId: hostId as `hst_${string}`, runId: row.runId as `run_${string}` },
          ...{ usageEventId: row.id, reason: flag },
        },
        { entityKind: 'host', entityId: hostId },
      );
    return inserted;
  }

  return (hostId, rows, tx, { last = false, quiet = false } = {}) => {
    const outcome = { recorded: 0, refused: 0, unknown: 0 };
    for (const raw of rows) {
      const parsed = MirroredUsageRowSchema.safeParse(raw);
      if (!parsed.success) {
        outcome.refused += 1;
        continue;
      }
      const run = sources?.run(hostId, parsed.data.runId, parsed.data.automationRunId);
      if (run) outcome.recorded += store(tx, hostId, parsed.data, run) ? 1 : 0;
      else if (last) outcome.refused += 1;
      else outcome.unknown += 1;
    }
    // One line for a page. A host decides how many rows are wrong.
    if (outcome.refused > 0 && !quiet)
      logger.warn('usage of a host refused', {
        ...{ code: 'usage.mirror_invalid', hostId, rows: outcome.refused },
      });
    return outcome;
  };
}
