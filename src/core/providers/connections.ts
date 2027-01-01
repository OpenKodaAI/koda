import type { Principal } from '@koda/contracts/principal';
import { catalogApiBrand, SEEDED_BRANDS, brandInfo } from '@koda/contracts/providers/brands';
import { PROVIDER_LIMITS, type ProviderBrand } from '@koda/contracts/entities/provider';
import type { CommandResult } from '../db';
import { KodaError } from '../kernel';
import { isUniqueViolation, providersChange, type ProvidersContext } from './context';
import { closePlanPeriod } from './plans';
import { watchStatus } from './status';
import type { ConnectionRow } from './store';
import { assertKeyAllowed, checkBaseUrl } from './urls';

/** Connection commands of L04 §3 (`addConnection`, `updateConnection`, `removeConnection`). */

const LOCAL_BRANDS: readonly ProviderBrand[] = ['ollama', 'custom'];

/**
 * Seeds one `removable = 0` row per catalogue brand that has none (L04 §2.1; breakdown §2.4):
 * idempotent, ids from `kernel/ids`, run at every normal boot. A brand whose name a user row
 * already took is skipped and logged. Returns the ids it inserted.
 */
export function seedBrandRows(ctx: ProvidersContext): string[] {
  const now = ctx.clock.now();
  return ctx.db.write((tx) => {
    const has = tx.conn.prepare(
      'select 1 from provider_connections where brand = ? and removable = 0',
    );
    const insert = tx.conn.prepare(
      `insert into provider_connections (id, brand, name, catalogue_provider, removable, created_at,
         updated_at) values (?, ?, ?, ?, 0, ?, ?)`,
    );
    const added: string[] = [];
    for (const brand of SEEDED_BRANDS) {
      if (has.get(brand)) continue;
      if (ctx.store.connectionCount() >= PROVIDER_LIMITS.connections) break;
      const info = brandInfo(brand);
      if (ctx.store.nameTaken(info.name)) {
        ctx.logger.warn('brand row not seeded: name taken', { brand });
        continue;
      }
      const id = ctx.ids.next('prv');
      insert.run(id, brand, info.name, info.catalogueProvider, now, now);
      added.push(id);
    }
    return added;
  });
}

export function requireConnection(ctx: ProvidersContext, id: string): ConnectionRow {
  const row = ctx.store.connection(id);
  if (!row) throw new KodaError('provider.not_found');
  return row;
}

/** The base URL calls go to: the stored one, else the brand's default (L04 §2.1). */
export function effectiveBaseUrl(row: ConnectionRow): string | null {
  return row.base_url ?? brandInfo(row.brand).defaultBaseUrl;
}

/**
 * The origin an API key on `row` is sent to, with `baseUrl` as its effective base URL (L04 §7).
 * Asked of provider-net, which owns where requests go (a test build's fake base included).
 */
export function keyOriginOf(
  ctx: ProvidersContext,
  row: ConnectionRow,
  baseUrl: string | null = effectiveBaseUrl(row),
): string {
  if (baseUrl === null) throw new KodaError('provider.invalid_url', { detail: 'no base URL' });
  return ctx.net.keyOrigin({
    connectionId: row.id,
    credentialId: null,
    brand: row.brand,
    baseUrl,
    credentialKind: 'api-key',
    secret: null,
  });
}

export interface AddConnectionInput {
  kind: 'catalog' | 'custom' | 'local' | 'acp';
  brand?: ProviderBrand | undefined;
  name: string;
  baseUrl?: string | undefined;
}

/** The brand an `addConnection` creates, by kind (L04 §3, §5.1; R101). */
function brandFor(input: AddConnectionInput): ProviderBrand {
  if (input.kind === 'custom') return 'custom';
  if (input.kind === 'local') {
    const brand = input.brand ?? 'ollama';
    if (!LOCAL_BRANDS.includes(brand)) throw new KodaError('provider.not_local');
    return brand;
  }
  const brand = input.brand;
  if (brand === undefined || !catalogApiBrand(brand)) {
    throw new KodaError('rpc.invalid_input', { detail: 'catalog connections need an API brand' });
  }
  return brand;
}

export function addConnection(
  ctx: ProvidersContext,
  input: AddConnectionInput,
): CommandResult<string> {
  // ACP agents are runtimes (L05, M6): the shape is frozen, the kind refused (breakdown §6 Q10).
  if (input.kind === 'acp') throw new KodaError('provider.subscription_unsupported');
  const brand = brandFor(input);
  const needsUrl = brand === 'custom';
  if (needsUrl && input.baseUrl === undefined) {
    throw new KodaError('provider.invalid_url', { detail: 'missing' });
  }
  const baseUrl = input.baseUrl === undefined ? null : checkBaseUrl(ctx, input.baseUrl).url;
  const now = ctx.clock.now();
  try {
    return ctx.db.write((tx) => {
      if (ctx.store.connectionCount() >= PROVIDER_LIMITS.connections) {
        throw new KodaError('provider.limit_reached', {
          params: { limit: PROVIDER_LIMITS.connections },
        });
      }
      if (ctx.store.nameTaken(input.name)) throw new KodaError('provider.name_taken');
      const id = ctx.ids.next('prv');
      tx.conn
        .prepare(
          `insert into provider_connections (id, brand, name, base_url, catalogue_provider,
             created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, brand, input.name, baseUrl, brandInfo(brand).catalogueProvider, now, now);
      return { value: id, changeSeq: ctx.feed.append(tx, [providersChange(id)]) };
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new KodaError('provider.name_taken');
    throw error;
  }
}

export interface UpdateConnectionInput {
  id: string;
  name?: string | undefined;
  baseUrl?: string | null | undefined;
  enabled?: boolean | undefined;
  maxInFlight?: number | undefined;
  maxConcurrentRuns?: number | null | undefined;
}

/**
 * `updateConnection` (L04 §3). A stored API key is bound to its connection's origin in the vault
 * (L04 §7): moving the base URL to another origin while an `api-key` credential exists is refused
 * with `provider.key_origin_changed` (the user removes the key and enters it again; nothing is
 * re-bound silently). Any change of the effective base URL makes the connection's credentials
 * `untested` (L04 §4.1): the last test was of another address.
 */
export function updateConnection(
  ctx: ProvidersContext,
  input: UpdateConnectionInput,
): CommandResult<string> {
  const row = requireConnection(ctx, input.id);
  let baseUrl = row.base_url;
  if (input.baseUrl !== undefined) {
    if (input.baseUrl === null && row.brand === 'custom') {
      throw new KodaError('provider.invalid_url', { detail: 'missing' });
    }
    baseUrl = input.baseUrl === null ? null : checkBaseUrl(ctx, input.baseUrl).url;
    const effective = baseUrl ?? brandInfo(row.brand).defaultBaseUrl;
    const keyed = ctx.store.credentials(row.id).some((c) => c.kind === 'api-key');
    if (keyed && effective !== null) {
      assertKeyAllowed(ctx, effective);
      if (keyOriginOf(ctx, row, effective) !== keyOriginOf(ctx, row)) {
        throw new KodaError('provider.key_origin_changed');
      }
    }
  }
  const moved =
    (baseUrl ?? brandInfo(row.brand).defaultBaseUrl) !==
    (row.base_url ?? brandInfo(row.brand).defaultBaseUrl);
  if (input.name !== undefined && ctx.store.nameTaken(input.name, row.id)) {
    throw new KodaError('provider.name_taken');
  }
  const next = {
    name: input.name ?? row.name,
    base_url: baseUrl,
    enabled: input.enabled === undefined ? row.enabled : input.enabled ? 1 : 0,
    max_in_flight: input.maxInFlight ?? row.max_in_flight,
    max_concurrent_runs:
      input.maxConcurrentRuns === undefined ? row.max_concurrent_runs : input.maxConcurrentRuns,
  };
  const status = watchStatus(ctx, row.id);
  try {
    return ctx.db.write((tx) => {
      const now = ctx.clock.now();
      tx.conn
        .prepare(
          `update provider_connections set name = @name, base_url = @base_url, enabled = @enabled,
             max_in_flight = @max_in_flight, max_concurrent_runs = @max_concurrent_runs,
             updated_at = @now where id = @id`,
        )
        .run({ ...next, now, id: row.id });
      if (moved) {
        tx.conn
          .prepare(
            `update provider_credentials set status = 'untested', updated_at = ?
              where connection_id = ? and status in ('ok', 'error')`,
          )
          .run(now, row.id);
        const ids = ctx.store.credentials(row.id).map((c) => c.id);
        tx.afterCommit(() => {
          for (const id of ids) ctx.boot.okThisBoot.delete(id);
          ctx.boot.localAnswered.delete(row.id);
        });
      }
      tx.afterCommit(() => status.settle());
      return { value: row.id, changeSeq: ctx.feed.append(tx, [providersChange(row.id)]) };
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new KodaError('provider.name_taken');
    throw error;
  }
}

/**
 * `removeConnection` (L04 §3, R99): refused for seeded rows; agents whose model, fallback or
 * pinned credential is on the connection fail it with `provider.in_use` unless `force`, which
 * clears their credential pins (their model ids stay and show `missing`, nothing is re-pointed).
 * Each credential's secret is deleted and its plan period closed; model-policy re-resolves the
 * defaults in the same transaction.
 */
export function removeConnection(
  ctx: ProvidersContext,
  input: { id: string; force?: boolean | undefined },
  principal: Principal,
): CommandResult<{ ok: true; unpinnedAgents: string[] }> {
  const row = requireConnection(ctx, input.id);
  if (row.removable === 0) throw new KodaError('provider.not_removable');
  const creds = ctx.store.credentials(row.id);
  const credIds = creds.map((c) => c.id);
  const users = ctx.agents.usersOfConnection(row.id, credIds);
  if (users.length > 0 && input.force !== true) {
    throw new KodaError('provider.in_use', {
      params: { count: users.length, agents: users.map((u) => u.name).join(', ') },
    });
  }
  const status = watchStatus(ctx, row.id);
  return ctx.db.write((tx) => {
    ctx.agents.unpinCredentials(tx, credIds, principal);
    const now = ctx.clock.now();
    for (const cred of creds) {
      if (cred.kind === 'cli') ctx.cli?.remove(tx, cred.id);
      closePlanPeriod(tx, cred.id, now);
      ctx.secrets.deleteOwned(tx, 'provider', cred.id, principal);
    }
    if (row.brand === 'acp')
      for (const id of tx.conn
        .prepare('select id from acp_agents where connection_id=?')
        .pluck()
        .all(row.id)) {
        if (typeof id === 'string') ctx.secrets.deleteOwned(tx, 'provider', id, principal);
      }
    ctx.removeConsents?.(tx, credIds, principal);
    ctx.defaults.onConnectionRemoved(tx, row.id, principal);
    tx.conn.prepare('delete from provider_connections where id = ?').run(row.id);
    tx.afterCommit(() => {
      ctx.boot.localAnswered.delete(row.id);
      if (status.before === 'connected') {
        ctx.bus.emit('provider.disconnected', { providerId: row.id });
      }
    });
    const changeSeq = ctx.feed.append(tx, [providersChange(row.id)]);
    return { value: { ok: true as const, unpinnedAgents: users.map((u) => u.id) }, changeSeq };
  });
}
