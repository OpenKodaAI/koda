import type { ModelKind } from '@koda/contracts/entities/model';
import { PROVIDER_LIMITS, type ModelView } from '@koda/contracts/entities/provider';
import type { Principal } from '@koda/contracts/principal';
import type { CommandResult } from '../db';
import { KodaError } from '../kernel';
import { providersChange, type ProvidersContext } from './context';
import { statusOf } from './status';
import { modelView, profileOf } from './views';

/** `providers.models` and `providers.setModelEnabled` (L04 §3, §2.3). */

export interface ModelsInput {
  connectionId?: string | undefined;
  enabledOnly?: boolean | undefined;
  kind: ModelKind;
}

/**
 * Models of one connection or all, of one `kind` (pickers ask `chat`). `enabledOnly` keeps models
 * the user enabled on connections that are enabled (L04 §2.1: a disabled connection is hidden).
 */
export function listModels(ctx: ProvidersContext, input: ModelsInput): ModelView[] {
  const rows =
    input.connectionId === undefined ? ctx.store.allModels() : ctx.store.models(input.connectionId);
  const enabledConnections = new Set(
    ctx.store
      .connections()
      .filter((c) => c.enabled === 1)
      .map((c) => c.id),
  );
  return rows
    .filter((r) => profileOf(r).kind === input.kind)
    .filter(
      (r) => !input.enabledOnly || (r.enabled === 1 && enabledConnections.has(r.connection_id)),
    )
    .map((r) => modelView(ctx, r));
}

/** The only user-owned column of the projection; ≤ 200 enabled per connection (§5.12). */
export function setModelEnabled(
  ctx: ProvidersContext,
  input: { modelId: string; enabled: boolean },
  principal: Principal,
): CommandResult<ModelView> {
  return ctx.db.write((tx) => {
    const row = ctx.store.model(input.modelId);
    if (!row) throw new KodaError('provider.model_not_found');
    const value = input.enabled ? 1 : 0;
    if (row.enabled === value) return { value: modelView(ctx, row), changeSeq: ctx.feed.head() };
    if (
      input.enabled &&
      ctx.store.enabledCount(row.connection_id) >= PROVIDER_LIMITS.enabledModelsPerConnection
    ) {
      throw new KodaError('provider.limit_reached', {
        params: { limit: PROVIDER_LIMITS.enabledModelsPerConnection },
      });
    }
    tx.conn.prepare('update models set enabled = ? where id = ?').run(value, row.id);
    // §5.8: a `fast`/`title` default naming a model now disabled becomes null.
    if (!input.enabled) ctx.defaults.onModelsWithdrawn(tx, [row.id], principal);
    // R99: an unset `chat`/`coding` takes the first model enabled on a connected connection
    // (a first sync may have enabled nothing: OpenRouter, custom endpoints).
    else if (statusOf(ctx, row.connection_id) === 'connected') {
      ctx.defaults.onModelsUsable(tx, row.connection_id, principal);
    }
    const changeSeq = ctx.feed.append(tx, [providersChange(row.connection_id)]);
    return { value: modelView(ctx, { ...row, enabled: value }), changeSeq };
  });
}
