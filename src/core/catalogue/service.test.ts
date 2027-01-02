import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import type { ModelProfile } from '@koda/contracts/entities/model';
import type { Id } from '@koda/contracts/ids';
import { createDomainBus, isKodaError, KodaError } from '../kernel';
import { createEventStore, createKernelMeta } from '../db';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { createCatalogue, type CatalogueModule } from './service';
import type { CatalogueFetchResult, ModelDirectory } from './ports';
import { META_FAILURES, META_LAST_REFRESH } from './refresh';

/** A models.dev body with the given Anthropic models (`[slug, output $/MTok]`). */
function body(models: [string, number][]): Uint8Array {
  const entries = Object.fromEntries(
    models.map(([id, output]) => [
      id,
      {
        id,
        name: id,
        tool_call: true,
        modalities: { input: ['text'], output: ['text'] },
        limit: { context: 200_000, output: 64_000 },
        cost: { input: 1, output },
      },
    ]),
  );
  return new TextEncoder().encode(
    JSON.stringify({ anthropic: { id: 'anthropic', models: entries } }),
  );
}

const PRV = 'prv_anthropic' as Id<'prv'>;

const directory: ModelDirectory = {
  brandConnection: (brand) => (brand === 'anthropic' ? PRV : null),
  model: (id) =>
    id === `${PRV}:sonnet`
      ? {
          id,
          connectionId: PRV,
          brand: 'anthropic',
          slug: 'sonnet',
          catalogueKey: 'anthropic/sonnet',
          profile: {} as ModelProfile,
          profileSource: 'catalogue',
          local: false,
        }
      : undefined,
  hasCatalogueKey: (key) => key === 'anthropic/sonnet' || key === 'anthropic/retired',
};

interface Harness {
  t: MigratedTestDb;
  module: CatalogueModule;
  answers: (CatalogueFetchResult | Error)[];
  fetches: { etag: string | null }[];
  events: { name: string; payload: unknown }[];
  settings: { networkRefresh: boolean };
  /** The state of the `sync_jobs` row at each `sync_job.changed`. */
  jobs: unknown[];
}

let open: Harness[] = [];
afterEach(() => {
  for (const h of open) {
    h.module.stop();
    h.t.close();
  }
  open = [];
});

function harness(t: MigratedTestDb = migratedTestDb()): Harness {
  const answers: (CatalogueFetchResult | Error)[] = [];
  const fetches: { etag: string | null }[] = [];
  const events: { name: string; payload: unknown }[] = [];
  const settings = { networkRefresh: true };
  const domainBus = createDomainBus();
  for (const name of ['catalogue.refreshed', 'price_rule.added'] as const) {
    domainBus.on(name, (payload) => events.push({ name, payload }));
  }
  const jobs: unknown[] = [];
  domainBus.on('sync_job.changed', () => jobs.push(jobRow(t)?.state));
  const files: Record<string, Uint8Array> = {
    'catalogue.json.gz': gzipSync(body([['sonnet', 15]])),
    'models.overrides.json': new TextEncoder().encode(
      JSON.stringify({
        version: 1,
        models: {
          'openai/hears': { name: 'Hears', kind: 'transcription', input: ['audio'] },
          'openai/corrected': { code: true },
        },
      }),
    ),
  };
  const module = createCatalogue({
    db: t.db,
    feed: t.feed,
    meta: createKernelMeta({ db: t.db, clock: t.clock }),
    clock: t.clock,
    ids: t.ids,
    logger: t.logger,
    domainBus,
    events: createEventStore(t),
    resources: { read: (name) => files[name] },
    settings: {
      refreshHours: () => Promise.resolve(24),
      networkRefresh: () => Promise.resolve(settings.networkRefresh),
    },
    directory,
    fetch: {
      fetchCatalogue: ({ etag }) => {
        fetches.push({ etag });
        const next = answers.shift();
        if (next === undefined) return Promise.reject(new KodaError('provider.unreachable'));
        return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
      },
    },
  });
  const h = { t, module, answers, fetches, events, settings, jobs };
  open.push(h);
  return h;
}

const remote = (models: [string, number][], etag = 'e1'): CatalogueFetchResult => ({
  notModified: false,
  body: body(models),
  etag,
});

interface JobRow {
  state: string;
  last_error: string | null;
  network_error: number;
  last_started_at: number | null;
  last_success_at: number | null;
  next_due_at: number | null;
}
const jobRow = (t: MigratedTestDb) =>
  t.db.conn
    .prepare(
      `select state, last_error, network_error, last_started_at, last_success_at, next_due_at
         from sync_jobs where id = 'catalogue:models.dev'`,
    )
    .get() as JobRow | undefined;

const priceRows = (t: MigratedTestDb) =>
  t.db.conn.prepare('SELECT * FROM price_rules ORDER BY catalogue_key, version').all();

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return isKodaError(error) ? error.code : 'not-koda';
  }
  return 'resolved';
}

function syncDetail(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return isKodaError(error) ? error.detail : 'not-koda';
  }
  return 'returned';
}

function syncCode(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return isKodaError(error) ? error.code : 'not-koda';
  }
  return 'returned';
}

describe('catalogue boot', () => {
  it('stores the bundled snapshot and the first price-rule versions at effective_from 0', () => {
    const { module, events } = harness();
    const first = module.priceRules.current('anthropic/sonnet');
    expect(first).toMatchObject({ version: 1, source: 'models.dev', effectiveFrom: 0 });
    expect(first?.rule.base.output).toBe(15_000_000);
    expect(events.filter((e) => e.name === 'price_rule.added')).toHaveLength(1);
    expect(module.catalogue.lookup('anthropic', 'sonnet')).toBe('anthropic/sonnet');
  });

  it('L04 §5.4: knows a model that only the overrides file describes, and no model of a mere correction', () => {
    const { module } = harness();
    const { catalogue } = module;
    expect(catalogue.lookup('openai', 'hears')).toBe('openai/hears');
    expect(catalogue.lookup('openai', 'corrected')).toBeUndefined();
    const request = { catalogueKey: 'openai/hears', brand: 'openai', slug: 'hears' } as const;
    expect(catalogue.profile(request).profile).toMatchObject({
      name: 'Hears',
      kind: 'transcription',
      input: ['audio'],
      tools: false,
    });
    expect(module.priceRules.current('openai/hears')).toBeNull();
  });

  it('adds no new price version on a second boot with the same snapshot', () => {
    const first = harness();
    const before = priceRows(first.t);
    const again = harness(first.t);
    expect(priceRows(again.t)).toEqual(before);
    expect(again.events).toHaveLength(0);
  });
});

describe('catalogue refresh (L04 §5.3)', () => {
  it('L04 AC 15: an invalid body keeps the snapshot and records the failure; a new price is version n+1', async () => {
    const { t, module, answers, events } = harness();
    const meta = createKernelMeta({ db: t.db, clock: t.clock });
    answers.push({
      notModified: false,
      body: new TextEncoder().encode('{"anthropic":{"models":7}}'),
      etag: 'x',
    });
    expect(await codeOf(module.refresh())).toBe('provider.catalogue_invalid');
    expect(meta.get(META_FAILURES)).toEqual({ day: '2026-01-01', count: 1 });
    expect(module.priceRules.current('anthropic/sonnet')?.rule.base.output).toBe(15_000_000);

    const before = t.clock.now();
    t.clock.advance(1_000);
    answers.push(remote([['sonnet', 18]]));
    const outcome = await module.refresh();
    expect(outcome).toMatchObject({ changedModels: 1, newPriceVersions: 1 });
    expect(module.priceRules.priceRuleAt('anthropic/sonnet', before)?.version).toBe(1);
    expect(module.priceRules.priceRuleAt('anthropic/sonnet', t.clock.now())).toMatchObject({
      version: 2,
      rule: { base: { output: 18_000_000 } },
    });
    expect(events.at(-1)).toEqual({
      name: 'catalogue.refreshed',
      payload: { source: 'remote', changedModels: 1, newPriceVersions: 1 },
    });
    expect(meta.get(META_LAST_REFRESH)).toBe(t.clock.now());
  });

  it('L21 invariant 10: a price-rule version change never rewrites an existing version', async () => {
    const { t, module, answers } = harness();
    const before = priceRows(t);
    answers.push(remote([['sonnet', 18]]));
    await module.refresh();
    const after = priceRows(t);
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after).toHaveLength(before.length + 1);
  });

  it('L21 invariant 10: no catalogue code updates or deletes price_rules rows', () => {
    for (const file of sourceFiles()) {
      expect(file.text, file.name).not.toMatch(/UPDATE\s+price_rules|DELETE\s+FROM\s+price_rules/i);
    }
  });

  it('L04 AC 37: a refresh that adds a flagship model never enables it', async () => {
    const { module, answers } = harness();
    answers.push(
      remote([
        ['sonnet', 15],
        ['opus-next', 75],
      ]),
    );
    await module.refresh();
    const views = module.api.catalogue({ brand: 'anthropic' });
    const added = views.find((v) => v.slug === 'opus-next');
    expect(added).toMatchObject({ enabled: false, tier: 'flagship', runtime: 'native' });
    expect(views.every((v) => !v.enabled)).toBe(true);
  });

  it('L04 AC 37: the catalogue module never writes the models table', () => {
    for (const file of sourceFiles()) {
      expect(file.text, file.name).not.toMatch(
        /(INSERT\s+(OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM)\s+models\b/i,
      );
    }
  });

  it('sends the stored ETag and only touches the snapshot when not modified', async () => {
    const { t, module, answers, fetches } = harness();
    answers.push(remote([['sonnet', 15]], 'etag-1'));
    await module.refresh();
    answers.push({ notModified: true });
    t.clock.advance(5_000);
    expect(await module.refresh()).toMatchObject({ changedModels: 0, newPriceVersions: 0 });
    expect(fetches.map((f) => f.etag)).toEqual([null, 'etag-1']);
  });

  it('fetches nothing when network refresh is off, also on request', async () => {
    const { module, fetches, settings } = harness();
    settings.networkRefresh = false;
    expect(await module.api.refreshCatalogue({})).toMatchObject({ value: { changedModels: 0 } });
    expect(fetches).toHaveLength(0);
  });

  it('keeps the last good remote snapshot across a restart', async () => {
    const first = harness();
    first.answers.push(remote([['sonnet', 18]]));
    await first.module.refresh();
    const again = harness(first.t);
    expect(again.module.priceRules.current('anthropic/sonnet')?.version).toBe(2);
    expect(again.module.catalogue.lookup('anthropic', 'sonnet')).toBe('anthropic/sonnet');
  });
});

describe('the catalogue sync job (L04 §5.3, L22 §2.1)', () => {
  /** Lets a refresh that nobody awaits settle. */
  const settle = async () => {
    for (let i = 0; i < 5; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
  };

  it('L04 AC 31: goes from running to failing without a network, then from running to idle', async () => {
    const { t, module, answers, jobs } = harness();
    expect(jobRow(t)).toBeUndefined();
    await expect(module.refresh()).rejects.toMatchObject({ code: 'provider.unreachable' });
    const failedAt = t.clock.now();
    expect(jobs).toEqual(['running', 'failing']);
    expect(jobRow(t)).toEqual({
      state: 'failing',
      last_error: 'provider.unreachable',
      network_error: 1,
      last_started_at: failedAt,
      last_success_at: null,
      next_due_at: null,
    });
    t.clock.advance(1_000);
    answers.push(remote([['sonnet', 20]]), { notModified: true });
    await module.refresh();
    expect(jobs.slice(2)).toEqual(['running', 'idle']);
    expect(jobRow(t)).toMatchObject({
      state: 'idle',
      last_error: null,
      network_error: 0,
      last_success_at: failedAt + 1_000,
    });
    await module.refresh();
    expect(jobs.slice(4)).toEqual(['running', 'idle']);
  });

  it('a server that answered badly is a failure of the source, not of the network', async () => {
    const { t, module, answers } = harness();
    answers.push(new KodaError('provider.overloaded'));
    await expect(module.refresh()).rejects.toMatchObject({ code: 'provider.overloaded' });
    expect(jobRow(t)).toMatchObject({ state: 'failing', network_error: 0 });
    answers.push({ notModified: false, body: new TextEncoder().encode('no'), etag: null });
    await expect(module.refresh()).rejects.toMatchObject({ code: 'provider.catalogue_invalid' });
    expect(jobRow(t)).toMatchObject({ last_error: 'provider.catalogue_invalid', network_error: 0 });
  });

  it('says when the next refresh is due, and a restart ends a refresh that was running', async () => {
    const first = harness();
    const { t } = first;
    first.answers.push(remote([['sonnet', 20]]));
    first.module.start();
    t.clock.advance(60_000);
    await settle();
    const day = 24 * 60 * 60_000;
    expect(jobRow(t)).toMatchObject({ state: 'idle', next_due_at: t.clock.now() + day });
    first.module.stop();
    t.db.conn.prepare("update sync_jobs set state = 'running'").run();
    const second = harness(t);
    expect(jobRow(t)).toMatchObject({ state: 'idle' });
    second.module.start();
    expect(jobRow(t)).toMatchObject({ next_due_at: t.clock.now() + 60_000 });
    t.db.conn
      .prepare("update sync_jobs set state = 'running', last_error = 'provider.unreachable'")
      .run();
    harness(t);
    expect(jobRow(t)).toMatchObject({ state: 'failing' });
  });

  it('"Sync now" starts one refresh, and nothing for another job or without the network refresh', async () => {
    const { t, module, answers, fetches, settings } = harness();
    expect(module.sync.runNow()).toEqual({ started: 0 });
    answers.push(remote([['sonnet', 20]]), { notModified: true });
    await module.refresh();
    expect(module.sync.runNow(['forge:rep_1'])).toEqual({ started: 0 });
    expect(module.sync.runNow(['catalogue:models.dev'])).toEqual({ started: 1 });
    expect(module.sync.runNow()).toEqual({ started: 1 });
    await settle();
    expect(fetches).toHaveLength(2);
    settings.networkRefresh = false;
    module.sync.runNow();
    await settle();
    expect(jobRow(t)).toBeUndefined();
    expect(module.sync.runNow()).toEqual({ started: 0 });
    expect(fetches).toHaveLength(2);
  });
});

describe('catalogue procedures (L04 §3)', () => {
  it('answers profile (model_not_found for an unknown id) and resolveEffort without errors', () => {
    const { module } = harness();
    const profile = module.api.profile({ modelId: `${PRV}:sonnet` });
    expect(profile).toMatchObject({ slug: 'sonnet', contextWindow: 200_000 });
    expect(profile.sources.contextWindow).toBe('bundled');
    expect(profile.price?.base.output).toBe(15_000_000);
    expect(profile).toMatchObject({ catalogueKey: 'anthropic/sonnet', priceSource: 'models.dev' });
    expect(syncCode(() => module.api.profile({ modelId: 'nope' }))).toBe(
      'provider.model_not_found',
    );
    expect(module.api.resolveEffort({ modelId: 'nope', effort: 'high' })).toEqual({
      effective: null,
      adjusted: false,
    });
    expect(module.api.resolveEffort({ modelId: `${PRV}:sonnet`, effort: 'high' })).toEqual({
      effective: null,
      adjusted: false,
    });
  });

  it('stores a valid model override, rejects an invalid one and removes it with an empty patch', () => {
    const { t, module } = harness();
    const head = t.feed.head();
    const set = module.api.setModelOverride({
      catalogueKey: 'anthropic/sonnet',
      patch: { contextWindow: 500_000 },
    });
    expect(set.value.contextWindow).toBe(500_000);
    expect(set.changeSeq).toBeGreaterThan(head);
    expect(module.api.profile({ modelId: `${PRV}:sonnet` }).sources.contextWindow).toBe('user');
    expect(
      syncCode(() =>
        module.api.setModelOverride({ catalogueKey: 'anthropic/sonnet', patch: { maxOutput: -5 } }),
      ),
    ).toBe('provider.override_invalid');
    module.api.setModelOverride({ catalogueKey: 'anthropic/sonnet', patch: {} });
    expect(module.api.profile({ modelId: `${PRV}:sonnet` }).contextWindow).toBe(200_000);
  });

  it('L04 §7: a stored override whose effort param walks the prototype is ignored and pollutes nothing', () => {
    const { t, module } = harness();
    // The hostile row, as a restored archive could carry it (the import sanitizer keeps it).
    const patch = {
      efforts: ['high'],
      defaultEffort: 'high',
      effortMap: { high: { kind: 'effort', param: '__proto__.polluted', value: 'yes' } },
    };
    t.db.write((tx) =>
      tx.conn
        .prepare(
          'INSERT INTO model_overrides (catalogue_key, patch_json, updated_at) VALUES (?, ?, 0)',
        )
        .run('anthropic/sonnet', JSON.stringify(patch)),
    );
    const profile = module.api.profile({ modelId: `${PRV}:sonnet` });
    expect(profile.efforts).toEqual([]);
    const call = module.effort.native({ ...profile, ...patch } as ModelProfile, 'high');
    expect(call.providerOptions).toEqual({});
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(
      syncCode(() =>
        module.api.setModelOverride({
          catalogueKey: 'anthropic/sonnet',
          patch: patch as unknown as Parameters<typeof module.api.setModelOverride>[0]['patch'],
        }),
      ),
    ).not.toBe('returned');
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it('appends a user price rule that wins, and rejects tiers out of order', () => {
    const { module, events } = harness();
    const rule = { base: { input: 2_000_000, output: 9_000_000 }, currency: 'USD' as const };
    const added = module.api.setPriceOverride({ catalogueKey: 'anthropic/sonnet', rule });
    expect(added.value.version).toBe(2);
    expect(module.priceRules.current('anthropic/sonnet')).toMatchObject({ source: 'user', rule });
    expect(events.at(-1)).toEqual({
      name: 'price_rule.added',
      payload: { priceRuleId: added.value.id, version: 2 },
    });
    const tiers = [
      { aboveTokens: 200_000, price: { input: 1 } },
      { aboveTokens: 100_000, price: { input: 1 } },
    ];
    expect(
      syncCode(() =>
        module.api.setPriceOverride({ catalogueKey: 'anthropic/sonnet', rule: { ...rule, tiers } }),
      ),
    ).toBe('provider.override_invalid');
  });
});

describe('catalogue overrides: keys and retries', () => {
  const rule = { base: { input: 2_000_000, output: 9_000_000 }, currency: 'USD' as const };
  const count = (t: MigratedTestDb, key: string) =>
    t.db.conn
      .prepare('SELECT count(*) FROM price_rules WHERE catalogue_key = ?')
      .pluck()
      .get(key) as number;

  it('L04 §3: an override for a key neither the catalogue nor a model row knows is refused', () => {
    const { t, module } = harness();
    const typo = 'anthropic/sonet';
    expect(syncCode(() => module.api.setPriceOverride({ catalogueKey: typo, rule }))).toBe(
      'provider.override_invalid',
    );
    expect(
      syncCode(() => module.api.setModelOverride({ catalogueKey: typo, patch: { code: true } })),
    ).toBe('provider.override_invalid');
    expect(count(t, typo)).toBe(0);
    expect(t.db.conn.prepare('SELECT count(*) FROM model_overrides').pluck().get()).toBe(0);
    // A key a model row still carries after the catalogue dropped it stays editable.
    expect(
      module.api.setPriceOverride({ catalogueKey: 'anthropic/retired', rule }).value.version,
    ).toBe(1);
  });

  it('L04 §2.5: a retried price override with the same rule appends no new version', () => {
    const { t, module, events } = harness();
    const first = module.api.setPriceOverride({ catalogueKey: 'anthropic/sonnet', rule });
    const emitted = events.length;
    const head = t.feed.head();
    const again = module.api.setPriceOverride({
      catalogueKey: 'anthropic/sonnet',
      rule: { currency: 'USD', base: { output: 9_000_000, input: 2_000_000 } },
    });
    expect(again.value).toEqual(first.value);
    expect(again.changeSeq).toBe(head);
    expect(events.length).toBe(emitted);
    expect(count(t, 'anthropic/sonnet')).toBe(2);
    const changed = module.api.setPriceOverride({
      catalogueKey: 'anthropic/sonnet',
      rule: { ...rule, base: { ...rule.base, input: 3_000_000 } },
    });
    expect(changed.value.version).toBe(3);
  });

  it('L04 §2.5: a price that was taken back leaves the published one, and every version stays', () => {
    const { t, module, events } = harness();
    const key = 'anthropic/sonnet';
    const published = module.priceRules.current(key);
    module.api.setPriceOverride({ catalogueKey: key, rule });
    const entered = t.clock.now();
    t.clock.advance(1_000);
    const back = module.api.setPriceOverride({ catalogueKey: key, rule: null });
    expect(module.priceRules.current(key)).toEqual(published);
    expect(module.priceRules.priceRuleAt(key, entered)).toMatchObject({ source: 'user', rule });
    expect(count(t, key)).toBe(3);
    const emitted = events.length;
    expect(module.api.setPriceOverride({ catalogueKey: key, rule: null }).value).toEqual(
      back.value,
    );
    expect(events.length).toBe(emitted);
    // The same price again is a new decision, not a retry.
    expect(module.api.setPriceOverride({ catalogueKey: key, rule }).value.version).toBe(4);
    expect(module.priceRules.current(key)).toMatchObject({ source: 'user', rule });
  });

  it('names the reason a price override is refused', () => {
    const { module } = harness();
    const key = 'anthropic/sonnet';
    const tiers = [
      { aboveTokens: 200_000, price: { input: 1 } },
      { aboveTokens: 100_000, price: { input: 1 } },
    ];
    const unordered = syncDetail(() =>
      module.api.setPriceOverride({ catalogueKey: key, rule: { ...rule, tiers } }),
    );
    const invalid = syncDetail(() =>
      module.api.setPriceOverride({
        catalogueKey: key,
        rule: { ...rule, base: { input: -1, output: 1 } },
      }),
    );
    expect(unordered).not.toEqual(invalid);
  });
});

function sourceFiles(): { name: string; text: string }[] {
  const dir = import.meta.dirname;
  return readdirSync(dir)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .map((name) => ({ name, text: readFileSync(join(dir, name), 'utf8') }));
}
