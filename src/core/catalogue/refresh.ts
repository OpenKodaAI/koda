import { asKodaError, type Clock, type DomainBus, type Logger } from '../kernel';
import type { ChangeFeed, Db, KernelMeta } from '../db';
import { canonical, type PriceRuleStore } from './price-rules';
import type { CatalogueFetch, CatalogueSettings } from './ports';
import { effectiveEntries, type CatalogueReader, type CatalogueState } from './reader';
import { MAX_CATALOGUE_BYTES } from './models-dev';
import { parseSnapshot } from './snapshot';
import type { SnapshotStore } from './snapshot-store';
import type { CatalogueJob } from './sync-job';

/**
 * The models.dev refresh (L04 §5.3): `If-None-Match`, 15 s, 25 MB; the body is validated before
 * anything is stored, and on any failure the active snapshot stays and the failure is counted in
 * `kernel_meta` (`catalogue.failuresToday`, max 3 tries a day). A good body is inserted inactive,
 * then activated together with its new price-rule versions in one transaction.
 */

export const REFRESH_TIMEOUT_MS = 15_000;
export const META_LAST_REFRESH = 'catalogue.lastRefreshAt';
export const META_FAILURES = 'catalogue.failuresToday';

export interface RefreshOutcome {
  changedModels: number;
  newPriceVersions: number;
  changeSeq: number;
}

/** The UTC day of `ms`, `YYYY-MM-DD`. */
export const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function failuresToday(meta: KernelMeta, now: number): number {
  const value = meta.get(META_FAILURES);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return 0;
  return value['day'] === utcDay(now) && typeof value['count'] === 'number' ? value['count'] : 0;
}

/** Keys whose effective fields or price differ between two states (added and removed included). */
function changedKeys(before: CatalogueState, after: CatalogueState): string[] {
  const a = effectiveEntries(before);
  const b = effectiveEntries(after);
  const keys = new Set([...a.keys(), ...b.keys()]);
  return [...keys].filter((key) => {
    const x = a.get(key);
    const y = b.get(key);
    if (!x || !y) return true;
    return canonical([x.fields, x.price]) !== canonical([y.fields, y.price]);
  });
}

export interface RefreshDeps {
  db: Db;
  feed: ChangeFeed;
  meta: KernelMeta;
  clock: Clock;
  logger: Logger;
  domainBus: DomainBus;
  fetch: CatalogueFetch;
  settings: CatalogueSettings;
  snapshots: SnapshotStore;
  priceRules: PriceRuleStore;
  reader: CatalogueReader;
  state: () => CatalogueState;
  swap: (next: CatalogueState) => void;
  job: CatalogueJob;
}

export function createRefresher(deps: RefreshDeps): () => Promise<RefreshOutcome> {
  const { db, feed, meta, clock, logger, snapshots, job } = deps;
  const none = (): RefreshOutcome => ({
    changedModels: 0,
    newPriceVersions: 0,
    changeSeq: feed.head(),
  });

  const fail = (error: unknown): never => {
    const now = clock.now();
    const count = failuresToday(meta, now) + 1;
    const failure = asKodaError(error);
    db.write((tx) => {
      meta.set(tx, META_FAILURES, { day: utcDay(now), count });
      job.failed(tx, failure);
    });
    logger.warn('catalogue refresh failed', { code: failure.code, failuresToday: count });
    throw error;
  };

  const download = async (): Promise<RefreshOutcome> => {
    const current = snapshots.active('remote');
    const answer = await deps.fetch.fetchCatalogue({
      etag: current?.etag ?? null,
      timeoutMs: REFRESH_TIMEOUT_MS,
      maxBytes: MAX_CATALOGUE_BYTES,
    });
    const now = clock.now();
    const touch = (etag: string | null) => {
      db.write((tx) => {
        if (current) snapshots.touchRemote(tx, current.id, etag, now);
        meta.set(tx, META_LAST_REFRESH, now);
        job.succeeded(tx);
      });
      return none();
    };
    if (answer.notModified) return touch(null);
    const parsed = parseSnapshot(answer.body);
    if (current?.sha256 === parsed.sha256) return touch(answer.etag);
    const before = deps.state();
    const next: CatalogueState = { ...before, remote: parsed.entries };
    const id = db.write((tx) =>
      snapshots.insertRemote(tx, {
        sha256: parsed.sha256,
        body: parsed.body,
        etag: answer.etag,
        at: now,
      }),
    );
    const keys = changedKeys(before, next);
    const { added, changeSeq } = db.write((tx) => {
      snapshots.activateRemote(tx, id);
      const versions = deps.priceRules.syncCatalogue(tx, effectiveEntries(next).values());
      meta.set(tx, META_LAST_REFRESH, now);
      job.succeeded(tx);
      const seq =
        keys.length > 0 || versions.length > 0
          ? feed.append(tx, [{ topic: 'providers', entityId: null, op: 'invalidate' }])
          : feed.head();
      return { added: versions, changeSeq: seq };
    });
    deps.swap(next);
    for (const version of added) {
      deps.domainBus.emit('price_rule.added', {
        priceRuleId: version.id,
        version: version.version,
      });
    }
    deps.domainBus.emit('catalogue.refreshed', {
      source: 'remote',
      changedModels: keys.length,
      newPriceVersions: added.length,
    });
    if (keys.length > 0) deps.reader.notify({ reason: 'refresh', keys });
    return { changedModels: keys.length, newPriceVersions: added.length, changeSeq };
  };

  const run = async (): Promise<RefreshOutcome> => {
    // Settings → Privacy: no network refresh at all, also on request (L04 §5.3).
    if (!(await deps.settings.networkRefresh())) {
      job.remove();
      return none();
    }
    job.started();
    return download().catch(fail);
  };

  let inFlight: Promise<RefreshOutcome> | undefined;
  return () => {
    inFlight ??= run().finally(() => {
      inFlight = undefined;
    });
    return inFlight;
  };
}
