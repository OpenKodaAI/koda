import type { JobSnapshot } from '@koda/contracts/entities/storage';
import type { SecretRef } from '@koda/contracts/entities/vault';
import type { ModelProfile } from '@koda/contracts/entities/model';
import { createEventStore, type ChangeFeed, type Db, type JsonValue } from '../db';
import { KodaError, createDomainBus, type Clock, type IdGenerator, type Logger } from '../kernel';
import { createProviders, type Providers } from './create-providers';
import { modelRefsOverDb } from '../agents';
import { statedEffort } from '../catalogue';
import { checkBaseUrl } from '../provider-net';
import type {
  CatalogueLookup,
  CatalogueMatch,
  DefaultsHooks,
  ListedModel,
  NetTarget,
  OpenRouterKeyInfo,
  PriceLookup,
  ProbeResult,
  ProviderNet,
  ProviderSecrets,
  PullJobs,
  PullReport,
  SecretInfo,
} from './ports';

/**
 * Test-only harness of `core/providers` (reached from `*.test.ts` only, not from `index.ts`): the
 * module on a migrated temp database with recording fakes of provider-net, the vault, the
 * catalogue, prices and the job queue. The caller passes `migratedTestDb()`.
 */

export interface HarnessBase {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  ids: IdGenerator;
  logger: Logger;
}

/** Secure Forms and vault rows in memory: a form holds one `key` value until claimed. */
export function fakeVault() {
  const forms = new Map<string, string>();
  const values = new Map<string, string>();
  const owners = new Map<string, string>();
  /** `allowed_origins` written by each claim (L03 §5.4). */
  const origins = new Map<string, string[]>();
  const unlocked = new Set<() => void>();
  let n = 0;
  let locked = false;
  const refOf = (id: string): SecretRef => `secret://${id}`;
  const secrets: ProviderSecrets = {
    claimForm(_tx, formId, owner, options) {
      const value = forms.get(formId);
      if (value === undefined) throw new KodaError('secure_form.not_found');
      forms.delete(formId);
      const id = `sec_01JF00000000000000000000${String(++n).padStart(2, '0')}`;
      values.set(id, value);
      owners.set(id, `${owner.ownerKind}:${owner.ownerId}`);
      origins.set(id, [...options.allowedOrigins]);
      return { key: refOf(id) };
    },
    bindUnbound(_tx, owner, allowed) {
      let count = 0;
      for (const [id, who] of owners) {
        if (who !== `${owner.ownerKind}:${owner.ownerId}` || origins.has(id)) continue;
        origins.set(id, [...allowed]);
        count++;
      }
      return count;
    },
    authorizeForm: () => undefined,
    peekForm(formId) {
      if (!forms.has(formId)) throw new KodaError('secure_form.not_found');
      return { key: refOf(`sec_draft_${formId}`) };
    },
    deleteOwned(_tx, ownerKind, ownerId) {
      let count = 0;
      for (const [id, owner] of owners) {
        if (owner !== `${ownerKind}:${ownerId}`) continue;
        owners.delete(id);
        values.delete(id);
        count++;
      }
      return count;
    },
  };
  const info: SecretInfo = {
    hint(secretId) {
      const value = values.get(secretId);
      return value === undefined ? null : `${value.slice(0, 3)}…${value.slice(-4)}`;
    },
    health(secretId) {
      if (!values.has(secretId)) return 'missing';
      return locked ? 'locked' : 'ok';
    },
    onUnlocked(fn) {
      unlocked.add(fn);
      return () => unlocked.delete(fn);
    },
  };
  return {
    secrets,
    info,
    /** A submitted Secure Form holding `value`; returns its id. */
    form(value: string): string {
      const id = `sfm_${String(forms.size + n + 1)}`;
      forms.set(id, value);
      return id;
    },
    valueOf: (ref: SecretRef) => values.get(ref.slice('secret://'.length)),
    originsOf: (ref: SecretRef) => origins.get(ref.slice('secret://'.length)),
    /** Makes a stored key look like one saved before origin binding (`allowed_origins` NULL). */
    unbind: (ref: SecretRef) => origins.delete(ref.slice('secret://'.length)),
    owners,
    lock() {
      locked = true;
    },
    unlock() {
      locked = false;
      for (const fn of [...unlocked]) fn();
    },
  };
}

type Probe = (target: NetTarget) => ProbeResult | Promise<ProbeResult>;

/** A scriptable provider-net: each method's behaviour is a field the test replaces. */
export function fakeNet() {
  const calls: { method: string; target?: NetTarget; slug?: string }[] = [];
  const held: (() => void)[] = [];
  const state = {
    probe: ((): ProbeResult => ({ latencyMs: 12, models: 3 })) as Probe,
    listing: [] as ListedModel[],
    listError: undefined as KodaError | undefined,
    discovered: [] as Awaited<ReturnType<ProviderNet['discoverLocal']>>,
    pullReports: [] as PullReport[],
    pullError: undefined as KodaError | undefined,
    /** The pull never ends by itself: it waits for its signal (cancel, Core stopping). */
    pullHang: false,
    pullSignals: [] as AbortSignal[],
    /** Connections whose listing waits until `releaseLists()` (a server that never answers). */
    listHang: new Set<string>(),
    openRouter: { limit: 10, usage: 2.5, limitReset: 'monthly' } as OpenRouterKeyInfo,
  };
  const net: ProviderNet = {
    async probe(target) {
      calls.push({ method: 'probe', target });
      return state.probe(target);
    },
    listModels(target) {
      calls.push({ method: 'listModels', target });
      if (state.listError) return Promise.reject(state.listError);
      if (target.connectionId !== null && state.listHang.has(target.connectionId))
        return new Promise((resolve) => held.push(() => resolve([])));
      return Promise.resolve(state.listing.map((m) => ({ ...m })));
    },
    discoverLocal() {
      calls.push({ method: 'discoverLocal' });
      return Promise.resolve(state.discovered);
    },
    async pull(target, slug, onProgress, signal) {
      calls.push({ method: 'pull', target, slug });
      state.pullSignals.push(signal);
      if (state.pullHang) {
        await new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener('abort', () => resolve(), { once: true });
        });
        throw new KodaError('rpc.cancelled');
      }
      for (const report of state.pullReports) {
        onProgress(report);
        // A real stream yields between reports: let a progress reader see each one.
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      if (state.pullError) throw state.pullError;
    },
    openRouterKey(target) {
      calls.push({ method: 'openRouterKey', target });
      return Promise.resolve(state.openRouter);
    },
    keyOrigin: (target) => new URL(target.baseUrl).origin,
    // The real policy: the module stores what provider-net will call (L04 §7).
    checkBaseUrl: (raw, options) => checkBaseUrl(raw, options),
  };
  return {
    net,
    state,
    calls,
    /** Answers every held listing with no models. */
    releaseLists() {
      for (const resolve of held.splice(0)) resolve();
    },
  };
}

/** A catalogue knowing `catalogueProvider/slug` → profile. */
export function fakeCatalogue(entries: Record<string, ModelProfile> = {}) {
  const refreshed = new Set<() => void>();
  const lookup: CatalogueLookup = {
    lookup(provider, slug): CatalogueMatch | null {
      const profile = entries[`${provider}/${slug}`];
      return profile ? { catalogueKey: `${provider}/${slug}`, profile, source: 'catalogue' } : null;
    },
    stated: statedEffort,
    onRefreshed(fn) {
      refreshed.add(fn);
      return () => refreshed.delete(fn);
    },
  };
  return {
    lookup,
    entries,
    refresh() {
      for (const fn of [...refreshed]) fn();
    },
  };
}

export const noTestPrices: PriceLookup = { current: () => null };

type Handler = Parameters<PullJobs['register']>[1];

/** The job queue in memory: `run()` executes queued jobs as the runner would. */
export function fakeJobs() {
  const jobs = new Map<
    string,
    { kind: string; payload: Record<string, JsonValue>; dedupKey: string; snap: JobSnapshot }
  >();
  const handlers = new Map<string, Handler>();
  const listeners = new Set<(id: string) => void>();
  let n = 0;
  const changed = (id: string) => {
    for (const l of [...listeners]) l(id);
  };
  const port: PullJobs = {
    enqueue(input) {
      for (const [id, job] of jobs) {
        const live = job.snap.status === 'queued' || job.snap.status === 'leased';
        if (live && job.dedupKey === input.dedupKey) return { id, deduped: true };
      }
      const id = `job_01JF00000000000000000000${String(++n).padStart(2, '0')}`;
      jobs.set(id, {
        kind: input.kind,
        payload: input.payload,
        dedupKey: input.dedupKey,
        snap: { status: 'queued', progress: null },
      });
      return { id, deduped: false };
    },
    get: (id) => jobs.get(id),
    snapshot: (id) => jobs.get(id)?.snap,
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    register(kind, handler) {
      handlers.set(kind, handler);
    },
    poke() {},
    cancel(id) {
      const job = jobs.get(id);
      if (!job) return;
      job.snap = { ...job.snap, status: 'cancelled' };
      changed(id);
    },
  };
  return {
    port,
    async run(): Promise<void> {
      for (const [id, job] of jobs) {
        if (job.snap.status !== 'queued') continue;
        const handler = handlers.get(job.kind);
        if (!handler) throw new Error(`no handler for ${job.kind}`);
        job.snap = { ...job.snap, status: 'leased' };
        changed(id);
        try {
          await handler(
            { id, payload: job.payload },
            {
              setProgress(progress) {
                job.snap = { ...job.snap, progress };
                changed(id);
              },
            },
          );
          // As storage's runner: a job cancelled while its handler ran stays cancelled.
          if (job.snap.status === 'leased') job.snap = { ...job.snap, status: 'done' };
        } catch (error) {
          const koda = error instanceof KodaError ? error : new KodaError('core.internal');
          if (job.snap.status === 'leased')
            job.snap = { ...job.snap, status: 'failed', error: koda.toJSON() };
        }
        changed(id);
      }
    },
  };
}

/** model-policy is not under test here: its hooks change nothing. */
export const noDefaultsHooks: DefaultsHooks = {
  onConnectionRemoved: () => {},
  onFirstConnected: () => {},
  onModelsUsable: () => {},
  onModelsWithdrawn: () => {},
};

export interface ProvidersHarnessOptions {
  catalogue?: CatalogueLookup;
  prices?: PriceLookup;
  defaults?: DefaultsHooks;
  testTimeoutSeconds?: number;
  /** Another harness's vault: a restart of the module over the same data. */
  vault?: ReturnType<typeof fakeVault>;
}

/** The module over `base` with fresh fakes; `start()` is left to the test. */
export function providersHarness(base: HarnessBase, options: ProvidersHarnessOptions = {}) {
  const vault = options.vault ?? fakeVault();
  const net = fakeNet();
  const jobs = fakeJobs();
  const bus = createDomainBus();
  const events = createEventStore({ db: base.db, clock: base.clock, ids: base.ids });
  const providers: Providers = createProviders({
    db: base.db,
    feed: base.feed,
    events,
    bus,
    clock: base.clock,
    ids: base.ids,
    logger: base.logger,
    secrets: vault.secrets,
    secretInfo: vault.info,
    net: net.net,
    catalogue: options.catalogue ?? fakeCatalogue().lookup,
    prices: options.prices ?? noTestPrices,
    agents: modelRefsOverDb({ db: base.db, feed: base.feed, clock: base.clock }),
    defaults: options.defaults ?? noDefaultsHooks,
    jobs: jobs.port,
    settings: { testTimeoutSeconds: () => options.testTimeoutSeconds ?? 20 },
  });
  return { providers, vault, net, jobs, bus, events };
}

/** Inserts an agent row (L10 §2 required columns only) referencing a connection or credential. */
export function insertAgent(
  db: Db,
  input: {
    id: string;
    name: string;
    providerId?: string | null;
    modelId?: string | null;
    credentialId?: string | null;
  },
): void {
  db.conn
    .prepare(
      `insert into agents (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue,
         output_dir, sort_key, created_at, updated_at, provider_id, model_id, credential_id)
       values (?, ?, ?, 'Writer', 's', 'bean', 'fog', '/out', 1, 0, 0, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.name,
      input.name.toLowerCase(),
      input.providerId ?? null,
      input.modelId ?? null,
      input.credentialId ?? null,
    );
}
