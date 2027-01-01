import { UsageEventInputSchema, type UsageEventInput } from '@koda/contracts/entities/usage';
import { KodaError, type Clock, type DomainBus, type IdGenerator, type Logger } from '../kernel';
import type { ChangeFeed, Db, EventPublisher, WriteTx } from '../db';
import { localBucket, resolveZone } from './buckets';
import { ZERO_COUNTS, computeCost, resolveCost } from './cost';
import { createMirror } from './mirror';
import { normaliseUsage } from './normalize';
import type {
  LocalModels,
  MirrorSources,
  PriceRules,
  RecordResult,
  TimezoneSetting,
  UsageEstimator,
  UsageLedger,
} from './ports';
import { prepareLedger, splitOf, type LedgerRow } from './store';
import { createUsageTopic } from './topic';

/** What `createUsageLedger` needs (M2 breakdown §2.5 step 3). */
export interface UsageDeps {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
  domainBus: DomainBus;
  priceRules: PriceRules;
  /** The `timezone` setting; `auto` resolves to `clock.zone()`. */
  timezone: TimezoneSetting;
  /** L07's counter (M3). Absent: a call without usage keeps unknown counts and an unknown cost. */
  estimator?: UsageEstimator;
  /** Absent: no model is known to be local, so `maxNextCallCost` follows its price rule. */
  localModels?: LocalModels;
  /** Absent: this Core has no hosts, and `mirror` knows no run. */
  mirrored?: MirrorSources;
  /** For `usage.mirror_flagged`. */
  publisher?: EventPublisher;
}

function invalidInput(issues: readonly { path: readonly PropertyKey[] }[]): KodaError {
  const paths = issues.map((i) => i.path.map(String).join('.') || '(root)').join(', ');
  return new KodaError('core.internal', { detail: `invalid usage event at ${paths}` });
}

/** What follows the insert of a row, whether the call ran here or on a host. */
function createWriter(deps: Pick<UsageDeps, 'db' | 'feed' | 'clock' | 'logger' | 'domainBus'>) {
  const { logger, domainBus } = deps;
  const statements = prepareLedger(deps.db.conn);
  const topic = createUsageTopic(deps);

  function emitRecorded(row: LedgerRow): void {
    const a = row.event.attribution ?? {};
    const split = splitOf(row.cost, row.event.source);
    // The input schema already bounds these to the `usage.recorded` payload shape.
    const { runId, rootRunId, agentId } = a;
    try {
      domainBus.emit('usage.recorded', {
        usageEventId: row.id,
        ...(runId === undefined ? {} : { runId }),
        ...(rootRunId === undefined ? {} : { rootRunId }),
        ...(agentId === undefined ? {} : { agentId }),
        billedMicro: split.billed,
        equivalentMicro: split.equivalent,
      });
    } catch (error) {
      logger.error('usage.recorded not delivered', { error, usageEventId: row.id });
    }
  }

  return {
    /** False when the ledger has the row already. */
    insert(tx: WriteTx, row: LedgerRow): boolean {
      if (!statements.insert(row)) return false;
      topic.touch(tx);
      tx.afterCommit(() => emitRecorded(row));
      return true;
    },
    idForKey: statements.idForKey,
    flush: () => topic.flush(),
  };
}
export type LedgerWriter = ReturnType<typeof createWriter>;

/** The ledger's write side (L21 §3 `record`, `mirror`, `maxNextCallCost`). */
export function createUsageLedger(deps: UsageDeps): UsageLedger {
  const { db, clock, ids, logger, priceRules } = deps;
  const writer = createWriter(deps);
  const zone = () => resolveZone(deps.timezone(), clock.zone());
  const mirror = createMirror({ ...deps, writer, zone });

  function buildRow(event: UsageEventInput): LedgerRow {
    const usage = normaliseUsage(event, deps.estimator);
    if (usage.clamped.length > 0)
      logger.warn('usage counts clamped to 0', { fields: usage.clamped, purpose: event.purpose });
    const cost = resolveCost({
      source: event.source,
      counts: usage.counts,
      toolFees: usage.toolFees,
      providerCostMicro: event.providerCostMicro,
      runtimeCostMicro: event.runtimeCostMicro,
      // The price snapshot is the rule in force when the call started (L21 §5.3).
      rule: () => priceRules.priceRuleAt(event.modelId, event.startedAt),
    });
    return {
      id: ids.next('use'),
      event,
      counts: usage.counts ?? ZERO_COUNTS,
      toolFees: usage.toolFees,
      cost,
      estimated: usage.estimated,
      estimateReason: usage.estimateReason,
      local: localBucket(event.at, zone()),
    };
  }

  function insert(tx: WriteTx, row: LedgerRow): RecordResult {
    if (!writer.insert(tx, row)) {
      const existing = writer.idForKey(row.event.idempotencyKey) ?? row.id;
      return { usageEventId: existing, recorded: false };
    }
    return { usageEventId: row.id, recorded: true };
  }

  return {
    record(input, tx) {
      const parsed = UsageEventInputSchema.safeParse(input);
      if (!parsed.success) throw invalidInput(parsed.error.issues);
      const row = buildRow(parsed.data);
      return tx ? insert(tx, row) : db.write((own) => insert(own, row));
    },
    mirror,
    maxNextCallCost(modelId, inputTokens, maxOutputTokens) {
      if (deps.localModels?.isLocal(modelId)) return { micro: 0 };
      const priced = priceRules.priceRuleAt(modelId, clock.now());
      if (!priced) return { micro: null };
      const whole = (n: number) => (Number.isSafeInteger(n) && n > 0 ? n : 0);
      const counts = { ...ZERO_COUNTS, input: whole(inputTokens), output: whole(maxOutputTokens) };
      return { micro: computeCost(counts, {}, priced.rule).micro };
    },
    close() {
      writer.flush();
    },
  };
}
