import { afterEach, describe, expect, it } from 'vitest';
import type { ModelProfile } from '@koda/contracts/entities/model';
import type { UsageEventInput } from '@koda/contracts/entities/usage';
import { createPriceRuleStore } from '../../catalogue';
import { migratedTestDb } from '../../db/testing';
import { createDomainBus } from '../../kernel';
import type { ConnectionInfo, ModelInfo, Providers } from '../../providers';
import { createUsageLedger } from '../../usage';
import { late } from './late';
import { localModelsOf, priceRulesOf } from './usage';

/**
 * The ledger as `compose` wires it (M2 breakdown §2.5 step 3): the real `priceRulesOf` and
 * `localModelsOf` over catalogue's real `createPriceRuleStore`, and a providers directory that
 * maps model ids to catalogue keys. The module's tests use a fake price port; these cases prove
 * the same ACs hold through the wiring, where versions are rows of `price_rules`.
 */

const CLOUD = 'prv_01JT0000000000000000000PA1';
const LOCAL = 'prv_01JT0000000000000000000PB1';
const KEY = 'anthropic/model-a';
const MODEL = `${CLOUD}:model-a`;
const LLAMA = `${LOCAL}:llama`;

function connection(id: string, local: boolean): ConnectionInfo {
  return {
    id,
    brand: local ? 'ollama' : 'anthropic',
    name: id,
    baseUrl: null,
    catalogueProvider: local ? null : 'anthropic',
    enabled: true,
    removable: local,
    status: 'connected',
    defaultCredentialId: null,
    defaultCredentialKind: local ? 'local' : 'api-key',
  };
}

function model(id: string, connectionId: string, catalogueKey: string | null): ModelInfo {
  return {
    id,
    connectionId,
    slug: id.slice(id.indexOf(':') + 1),
    catalogueKey,
    profile: {} as ModelProfile,
    profileSource: 'catalogue',
    enabled: true,
    available: true,
    priceRuleId: null,
  };
}

let keySeq = 0;
/** A 1,000-in / 500-out chat call on `MODEL`. */
function usageEvent(over: Partial<UsageEventInput> = {}): UsageEventInput {
  keySeq += 1;
  return {
    startedAt: 0,
    at: 0,
    idempotencyKey: `run_wiring:${keySeq}:0:model-a:0`,
    purpose: 'chat',
    runtime: 'native',
    source: 'api',
    providerId: CLOUD,
    credentialId: 'crd_01JT0000000000000000000CA1',
    providerBrand: 'anthropic',
    providerLabel: 'Anthropic',
    modelId: MODEL,
    modelSlug: 'model-a',
    modelLabel: 'Model A',
    calls: 1,
    usage: { inputTokens: 1000, outputTokens: 500 },
    status: 'ok',
    ...over,
  };
}

const connections = [connection(CLOUD, false), connection(LOCAL, true)];
const models = [model(MODEL, CLOUD, KEY), model(LLAMA, LOCAL, null)];

let t: ReturnType<typeof migratedTestDb> | undefined;
afterEach(() => {
  t?.close();
  t = undefined;
});

function composed() {
  t = migratedTestDb();
  const db = t;
  const store = createPriceRuleStore({ db: db.db, ids: db.ids, clock: db.clock });
  const providers = late<Pick<Providers, 'directory'>>('providers');
  providers.set({
    directory: {
      connections: () => connections,
      connection: (id) => connections.find((c) => c.id === id),
      isConnected: () => true,
      credentials: () => [],
      credential: () => undefined,
      model: (id) => models.find((m) => m.id === id),
      models: () => models,
    },
  });
  const ledger = createUsageLedger({
    db: db.db,
    feed: db.feed,
    clock: db.clock,
    ids: db.ids,
    logger: db.logger,
    domainBus: createDomainBus(),
    priceRules: priceRulesOf({ priceRules: store }, providers),
    localModels: localModelsOf(providers),
    timezone: () => 'UTC',
  });
  const row = (id: string) =>
    db.db.conn
      .prepare(
        'select cost_micro, cost_source, price_rule_id, price_rule_version from usage_events where id = ?',
      )
      .get(id) as {
      cost_micro: number | null;
      cost_source: string;
      price_rule_id: string | null;
      price_rule_version: number | null;
    };
  return { db, store, ledger, row };
}

const rule = (input: number) => ({ base: { input, output: 1_000_000 }, currency: 'USD' as const });

describe('usage ledger over the composed price rules (L21 §5.3, L04 §2.5)', () => {
  it('L04 §2.5 / R102: the first price-rule version prices a call stamped before it was written', () => {
    const { db, store, ledger, row } = composed();
    db.clock.advance(1_000_000);
    const first = db.db.write((tx) => store.append(tx, KEY, 'models.dev', rule(3_000_000)));
    // The call's clock is behind the Core's (skew): `at` predates the rule's insert time.
    const at = db.clock.now() - 500_000;
    const id = ledger.record(usageEvent({ modelId: MODEL, startedAt: at - 1, at })).usageEventId;
    expect(row(id)).toEqual({
      cost_micro: 3_500,
      cost_source: 'computed',
      price_rule_id: first.id,
      price_rule_version: 1,
    });
  });

  it('L21 AC 14 invariant 10: a new price-rule version never changes cost_micro of stored rows', () => {
    const { db, store, ledger, row } = composed();
    db.clock.advance(1_000_000);
    db.db.write((tx) => store.append(tx, KEY, 'models.dev', rule(3_000_000)));
    const at = () => db.clock.now();
    const before = Array.from(
      { length: 5 },
      (_, i) =>
        ledger.record(
          usageEvent({
            idempotencyKey: `run_a:${i}:0:a:0`,
            modelId: MODEL,
            startedAt: at(),
            at: at(),
          }),
        ).usageEventId,
    );
    const stored = before.map(row);

    db.clock.advance(60_000);
    const v2 = db.db.write((tx) => store.append(tx, KEY, 'user', rule(9_000_000)));
    db.clock.advance(60_000);
    const after = ledger.record(
      usageEvent({ idempotencyKey: 'run_b:0:0:a:0', modelId: MODEL, startedAt: at(), at: at() }),
    ).usageEventId;

    expect(before.map(row)).toEqual(stored);
    expect(row(after)).toMatchObject({
      price_rule_id: v2.id,
      price_rule_version: 2,
      cost_micro: 9_500,
    });
    // A late report of an old call keeps the version in force when it ran.
    const late = ledger.record(
      usageEvent({ idempotencyKey: 'run_c:0:0:a:0', modelId: MODEL, startedAt: 1, at: 1 }),
    ).usageEventId;
    expect(row(late)).toMatchObject({ price_rule_version: 1, cost_micro: 3_500 });
  });

  it('L21 §5.3: a model on a local connection costs 0 through the directory, with no rule', () => {
    const { ledger, row } = composed();
    const id = ledger.record(usageEvent({ modelId: LLAMA, source: 'local' })).usageEventId;
    expect(row(id)).toMatchObject({ cost_micro: 0, price_rule_id: null });
  });
});
