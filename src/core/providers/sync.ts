import type { ModelProfile } from '@koda/contracts/entities/model';
import { PROVIDER_LIMITS } from '@koda/contracts/entities/provider';
import type { Principal } from '@koda/contracts/principal';
import type { CommandResult, WriteTx } from '../db';
import { KodaError } from '../kernel';
import { effectiveBaseUrl, requireConnection } from './connections';
import { emitAfterCommit, providersChange, type ProvidersContext } from './context';
import type { CliListing, NetTarget } from './ports';
import { plan, type Planned } from './listed-model';
import { statusOf } from './status';
import { refOfSecret, type ConnectionRow, type ModelRow } from './store';

/** Model sync (L04 §5.4): one transaction per connection, idempotent, never deletes a row. */

const LIST_TIMEOUT_MS = 15_000;
const FIRST_CONNECT_ENABLE = 6;
const ENABLE_TIERS: readonly ModelProfile['tier'][] = ['flagship', 'balanced', 'fast'];

export interface SyncCounts {
  added: number;
  removed: number;
  updated: number;
}

/** The target of calls on a stored connection, with its default credential's key reference. */
export function targetOf(ctx: ProvidersContext, row: ConnectionRow): NetTarget {
  const baseUrl = effectiveBaseUrl(row);
  if (baseUrl === null) throw new KodaError('provider.invalid_url', { detail: 'no base URL' });
  const def =
    row.default_credential_id === null
      ? undefined
      : ctx.store.credential(row.default_credential_id);
  return {
    connectionId: row.id,
    credentialId: def?.id ?? null,
    brand: row.brand,
    baseUrl,
    credentialKind: def?.kind ?? (row.brand === 'ollama' ? 'local' : 'none'),
    secret: refOfSecret(def?.secret_id ?? null),
  };
}

/** §5.4 step 4: the models the first connect enables (≤ 6; OpenRouter none; local all). */
function firstEnabled(
  row: ConnectionRow,
  local: boolean,
  planned: readonly Planned[],
): Set<string> {
  if (row.brand === 'openrouter') return new Set();
  if (local)
    return new Set(planned.slice(0, PROVIDER_LIMITS.enabledModelsPerConnection).map((p) => p.id));
  const rank = (p: Planned) => ENABLE_TIERS.indexOf(p.profile.tier);
  const eligible = planned.filter(
    (p) => p.found && p.profile.kind === 'chat' && rank(p) >= 0 && !p.profile.deprecated,
  );
  const sorted = eligible
    .map((p, i) => ({ p, i }))
    .sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i);
  return new Set(sorted.slice(0, FIRST_CONNECT_ENABLE).map((x) => x.p.id));
}

function apply(
  ctx: ProvidersContext,
  tx: WriteTx,
  row: ConnectionRow,
  planned: readonly Planned[],
  enable: ReadonlySet<string>,
): SyncCounts & { hidden: string[] } {
  const now = ctx.clock.now();
  const existing = new Map(ctx.store.models(row.id).map((m) => [m.id, m] as const));
  const insert = tx.conn.prepare(
    `insert into models (id, connection_id, slug, catalogue_key, profile_json, profile_source,
       enabled, available, price_rule_id, synced_at) values (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  );
  const update = tx.conn.prepare(
    `update models set catalogue_key = ?, profile_json = ?, profile_source = ?, available = 1,
       price_rule_id = ?, synced_at = ? where id = ?`,
  );
  const counts = { added: 0, removed: 0, updated: 0, hidden: [] as string[] };
  const listed = new Set<string>();
  for (const p of planned) {
    listed.add(p.id);
    const old: ModelRow | undefined = existing.get(p.id);
    if (!old) {
      insert.run(
        p.id,
        row.id,
        p.slug,
        p.catalogueKey,
        p.profileJson,
        p.source,
        enable.has(p.id) ? 1 : 0,
        p.priceRuleId,
        now,
      );
      counts.added++;
      continue;
    }
    const same =
      old.catalogue_key === p.catalogueKey &&
      old.profile_json === p.profileJson &&
      old.profile_source === p.source &&
      old.price_rule_id === p.priceRuleId &&
      old.available === 1;
    if (same) continue;
    update.run(p.catalogueKey, p.profileJson, p.source, p.priceRuleId, now, p.id);
    counts.updated++;
  }
  const hide = tx.conn.prepare('update models set available = 0, synced_at = ? where id = ?');
  for (const old of existing.values()) {
    if (listed.has(old.id) || old.available === 0) continue;
    hide.run(now, old.id);
    counts.hidden.push(old.id);
    counts.removed++;
  }
  return counts;
}

/** First connect: rows an earlier, unconnected sync wrote disabled are enabled like new ones. */
function enableListed(tx: WriteTx, enable: ReadonlySet<string>): number {
  const on = tx.conn.prepare('update models set enabled = 1 where id = ? and enabled = 0');
  let n = 0;
  for (const id of enable) n += on.run(id).changes;
  return n;
}

/**
 * Lists the connection's models and projects them into `models`: new rows `enabled = 0` except
 * on the first connect (the first sync while connected; `models_synced_at IS NULL`), rows no longer listed `available = 0`. A
 * second run with the same inputs changes nothing and publishes nothing.
 */
export async function syncModels(
  ctx: ProvidersContext,
  connectionId: string,
  principal: Principal,
): Promise<CommandResult<SyncCounts>> {
  const row = requireConnection(ctx, connectionId);
  const id = row.default_credential_id;
  if (id && ctx.store.credential(id)?.kind === 'cli') {
    if (!ctx.cli) throw new KodaError('provider.subscription_unsupported');
    const result = await ctx.cli.probe(id, false);
    if (!result.signedIn) throw new KodaError('provider.cli_signed_out');
    return syncCli(ctx, row, id, result.listing, principal);
  }
  const target = targetOf(ctx, row);
  const local = target.credentialKind === 'local';
  const listing = await ctx.net.listModels(target, { timeoutMs: LIST_TIMEOUT_MS });
  if (local) ctx.boot.localAnswered.set(row.id, true);
  const seen = new Set<string>();
  const unique = listing.filter((l) => !seen.has(l.slug) && seen.add(l.slug));
  const capped = unique.slice(0, PROVIDER_LIMITS.listedModelsPerConnection);
  return project(
    ctx,
    connectionId,
    principal,
    local,
    capped.map((l) => plan(ctx, row, local, l)),
  );
}
/** The levels of the catalogue for a program that states none. It has no way to turn thinking off. */
const knownLevels = (p: Planned) =>
  p.found ? p.profile.efforts.filter((level) => level !== 'none') : null;

export function syncCli(
  ctx: ProvidersContext,
  row: ConnectionRow,
  id: string,
  listing: CliListing[],
  principal: Principal,
) {
  const runtime = ctx.store.credential(id)?.runtime;
  if (runtime !== 'codex' && runtime !== 'claude-cli' && runtime !== 'copilot' && runtime !== 'acp')
    throw new KodaError('provider.subscription_unsupported');
  const fresh = requireConnection(ctx, row.id);
  if (
    fresh.default_credential_id !== id ||
    !fresh.enabled ||
    ctx.store.credential(id)?.status !== 'ok'
  )
    throw new KodaError('db.conflict');
  const planned = [...new Map(listing.map((l) => [l.slug, l])).values()]
    .slice(0, PROVIDER_LIMITS.listedModelsPerConnection)
    .map((l) => {
      const named = l.name === undefined ? {} : { name: l.name };
      const p = plan(ctx, row, false, { slug: l.slug, tools: true, ...named });
      const profile = {
        ...p.profile,
        ...ctx.catalogue.stated({
          brand: row.brand,
          runtime,
          slug: l.slug,
          levels: l.efforts ?? knownLevels(p),
          preferred: l.defaultEffort,
          maxOutput: p.profile.maxOutput,
        }),
        runtime,
        webSearch: false,
      } satisfies ModelProfile;
      return {
        ...p,
        profile,
        profileJson: JSON.stringify(profile),
        found: true,
        source: 'runtime' as const,
        priceRuleId: null,
      };
    });
  return project(ctx, row.id, principal, false, planned);
}
function project(
  ctx: ProvidersContext,
  connectionId: string,
  principal: Principal,
  local: boolean,
  planned: Planned[],
) {
  return ctx.db.write((tx) => {
    const fresh = requireConnection(ctx, connectionId);
    // "First connect" is the first sync while connected: a sync of a connection without a
    // working credential (OpenRouter lists keyless, Ollama answers before it is added) lists
    // models but leaves `models_synced_at` null, so the first connect is still to come.
    const connected = statusOf(ctx, fresh.id) === 'connected';
    const first = connected && fresh.models_synced_at === null;
    const enable = first ? firstEnabled(fresh, local, planned) : new Set<string>();
    const { hidden, ...counts } = apply(ctx, tx, fresh, planned, enable);
    if (first) counts.updated += enableListed(tx, enable);
    // §5.8: a `fast`/`title` default naming a model no longer listed becomes null.
    if (hidden.length > 0) ctx.defaults.onModelsWithdrawn(tx, hidden, principal);
    if (connected) {
      tx.conn
        .prepare('update provider_connections set models_synced_at = ? where id = ?')
        .run(ctx.clock.now(), fresh.id);
    }
    if (first) ctx.defaults.onFirstConnected(tx, fresh.id, principal);
    const changed = counts.added + counts.removed + counts.updated > 0;
    if (!changed) return { value: counts, changeSeq: ctx.feed.head() };
    emitAfterCommit(ctx, tx, 'provider.models_synced', { providerId: fresh.id, ...counts });
    return { value: counts, changeSeq: ctx.feed.append(tx, [providersChange(fresh.id)]) };
  });
}
