import { join } from 'node:path';
import type { PriceRule } from '@koda/contracts/entities/price';
import type { UsageEventInput } from '@koda/contracts/entities/usage';
import { MIGRATIONS, createChangeFeed, createEventStore, openDb, runMigrations } from '../db';
import { createDomainBus, type DomainEvents } from '../kernel';
import { tempDir, testKernel } from '../kernel/testing';
import { createUsageLedger } from './recorder';
import type { LocalModels, MirrorSources, PricedRule, PriceRules, UsageEstimator } from './ports';

/**
 * Test-only harness of the usage module: a migrated temp database, the fake kernel with a
 * time-zone-aware clock, a fake `PriceRules` (append-only versions per model) and a recording
 * domain bus. Reached only from `*.test.ts`.
 */

interface Version {
  effectiveFrom: number;
  priced: PricedRule;
}

/** A fake of catalogue's `PriceRules`: per model, the newest version with `effectiveFrom ≤ at`. */
export function fakePriceRules() {
  const byModel = new Map<string, Version[]>();
  let seq = 0;
  const port: PriceRules & {
    add(modelId: string, rule: PriceRule, effectiveFrom?: number): PricedRule;
    lookups: { modelId: string; at: number }[];
  } = {
    lookups: [],
    priceRuleAt(modelId, at) {
      port.lookups.push({ modelId, at });
      const versions = byModel.get(modelId) ?? [];
      const live = versions.filter((v) => v.effectiveFrom <= at);
      return live.at(-1)?.priced ?? null;
    },
    add(modelId, rule, effectiveFrom = 0) {
      const versions = byModel.get(modelId) ?? [];
      seq += 1;
      const priced: PricedRule = {
        id: `prr_${String(seq).padStart(26, '0')}`,
        version: versions.length + 1,
        rule,
      };
      versions.push({ effectiveFrom, priced });
      byModel.set(modelId, versions);
      return priced;
    },
  };
  return port;
}

export interface UsageHarnessOptions {
  start?: number;
  zone?: string;
  /** The `timezone` setting value; default `auto`. */
  timezone?: string;
  estimator?: UsageEstimator;
  localModels?: LocalModels;
  mirrored?: MirrorSources;
}

export function usageHarness(options: UsageHarnessOptions = {}) {
  const dir = tempDir('koda-usage-');
  const kernel = testKernel(options.start);
  if (options.zone) kernel.clock.setZone(options.zone);
  const file = join(dir.path, 'koda.db');
  const db = openDb(file, kernel);
  runMigrations(db, {
    migrations: MIGRATIONS,
    appVersion: 'test',
    clock: kernel.clock,
    logger: kernel.logger,
    backupDir: dir.path,
    dbFile: file,
  });
  const feed = createChangeFeed({ db, clock: kernel.clock, bus: kernel.bus });
  const domainBus = createDomainBus();
  const events = {
    events: createEventStore({ db, clock: kernel.clock, ids: kernel.ids }),
    domainBus,
  };
  const recorded: DomainEvents['usage.recorded'][] = [];
  domainBus.on('usage.recorded', (payload) => recorded.push(payload));
  const prices = fakePriceRules();
  let timezone = options.timezone ?? 'auto';
  const ledger = createUsageLedger({
    db,
    feed,
    clock: kernel.clock,
    ids: kernel.ids,
    logger: kernel.logger,
    domainBus,
    priceRules: prices,
    timezone: () => timezone,
    ...(options.estimator ? { estimator: options.estimator } : {}),
    publisher: events,
    ...(options.mirrored ? { mirrored: options.mirrored } : {}),
    ...(options.localModels ? { localModels: options.localModels } : {}),
  });
  return {
    ...kernel,
    file,
    db,
    feed,
    domainBus,
    recorded,
    prices,
    ledger,
    setTimezone(value: string) {
      timezone = value;
    },
    close() {
      ledger.close();
      db.close();
      dir.cleanup();
    },
  };
}

export type UsageHarness = ReturnType<typeof usageHarness>;

let keySeq = 0;

/** A valid native `api` call report; override any field. */
export function usageEvent(over: Partial<UsageEventInput> = {}): UsageEventInput {
  keySeq += 1;
  return {
    startedAt: Date.UTC(2026, 0, 1, 10),
    at: Date.UTC(2026, 0, 1, 10, 0, 5),
    idempotencyKey: `run_test:${keySeq}:0:model-a:0`,
    purpose: 'chat',
    runtime: 'native',
    source: 'api',
    providerId: 'prv_01JT0000000000000000000PA1',
    credentialId: 'crd_01JT0000000000000000000CA1',
    providerBrand: 'anthropic',
    providerLabel: 'Anthropic',
    modelId: 'prv_01JT0000000000000000000PA1:model-a',
    modelSlug: 'model-a',
    modelLabel: 'Model A',
    calls: 1,
    usage: { inputTokens: 1000, outputTokens: 500 },
    status: 'ok',
    ...over,
  };
}

/** `price` micro-USD per MTok for input and output, nothing else. */
export function flatRule(input: number, output: number): PriceRule {
  return { base: { input, output }, currency: 'USD' };
}
