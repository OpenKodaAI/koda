import { ProfileSourceSchema } from '@koda/contracts/entities/model';
import type { ProvidersContext } from './context';
import type {
  ConnectionInfo,
  CredentialInfo,
  CredentialSelection,
  ModelInfo,
  ProviderDirectory,
} from './ports';
import { connectionStatus, deriveCredential, statusOf } from './status';
import { refOfSecret, type ConnectionRow, type CredentialRow, type ModelRow } from './store';
import { maxConcurrentRuns, profileOf } from './views';

/** The offered read ports (L04 §3 "Internal ports"): directory, selection, limits. */

function connectionInfo(ctx: ProvidersContext, row: ConnectionRow): ConnectionInfo {
  const creds = ctx.store.credentials(row.id);
  const def = creds.find((c) => c.id === row.default_credential_id);
  return {
    id: row.id,
    brand: row.brand,
    name: row.name,
    baseUrl: row.base_url,
    catalogueProvider: row.catalogue_provider,
    enabled: row.enabled === 1,
    removable: row.removable === 1,
    status: connectionStatus(row, creds, ctx.secretInfo, ctx.boot),
    defaultCredentialId: row.default_credential_id,
    defaultCredentialKind: def?.kind ?? null,
  };
}

function credentialInfo(ctx: ProvidersContext, row: CredentialRow): CredentialInfo {
  return {
    id: row.id,
    connectionId: row.connection_id,
    kind: row.kind,
    status: deriveCredential(row, ctx.secretInfo).status,
    // A consent changed in the database after the load is not honoured (adv-m3 tools #2).
    rotateOnLimit: row.rotate_on_limit === 1 && (ctx.rotationConsent?.(row.id) ?? true),
    secret: refOfSecret(row.secret_id),
  };
}

function modelInfo(row: ModelRow): ModelInfo {
  return {
    id: row.id,
    connectionId: row.connection_id,
    slug: row.slug,
    catalogueKey: row.catalogue_key,
    profile: profileOf(row),
    // The column's CHECK holds the enum; an unknown value reads as the weakest source.
    profileSource: ProfileSourceSchema.catch('inferred').parse(row.profile_source),
    enabled: row.enabled === 1,
    available: row.available === 1,
    priceRuleId: row.price_rule_id,
  };
}

export function createDirectory(ctx: ProvidersContext): ProviderDirectory {
  return {
    connections: () => ctx.store.connections().map((r) => connectionInfo(ctx, r)),
    connection(id) {
      const row = ctx.store.connection(id);
      return row ? connectionInfo(ctx, row) : undefined;
    },
    isConnected: (id) => statusOf(ctx, id) === 'connected',
    credentials: (id) => ctx.store.credentials(id).map((r) => credentialInfo(ctx, r)),
    credential(id) {
      const row = ctx.store.credential(id);
      return row ? credentialInfo(ctx, row) : undefined;
    },
    model(id) {
      const row = ctx.store.model(id);
      return row ? modelInfo(row) : undefined;
    },
    models: (id) =>
      (id === undefined ? ctx.store.allModels() : ctx.store.models(id)).map(modelInfo),
  };
}

const usable = (c: CredentialInfo) => c.status !== 'error' && c.status !== 'signed-out';

export function createSelection(ctx: ProvidersContext): CredentialSelection {
  return {
    /**
     * §5.2: the agent's pin, else the connection's default. Only when that one is unavailable
     * (§5.9: in `unavailable`, or `error`/`signed-out`) are other credentials of the connection
     * tried, in creation order, and only those with `rotate_on_limit = 1`; so rotation never
     * moves a subscription to a billed key the user did not mark.
     */
    selectCredential(connectionId, agent, unavailable = new Set()) {
      const row = ctx.store.connection(connectionId);
      if (!row) return null;
      const creds = ctx.store.credentials(row.id).map((c) => credentialInfo(ctx, c));
      const chosenId = agent.credentialId ?? row.default_credential_id;
      const chosen = creds.find((c) => c.id === chosenId);
      if (!chosen) return null;
      if (usable(chosen) && !unavailable.has(chosen.id)) return chosen;
      return (
        creds.find(
          (c) => c.id !== chosen.id && c.rotateOnLimit && usable(c) && !unavailable.has(c.id),
        ) ?? null
      );
    },
    concurrency(connectionId) {
      const row = ctx.store.connection(connectionId);
      if (!row) return { maxInFlight: 4, maxConcurrentRuns: 4 };
      const def =
        row.default_credential_id === null
          ? undefined
          : ctx.store.credential(row.default_credential_id);
      return { maxInFlight: row.max_in_flight, maxConcurrentRuns: maxConcurrentRuns(row, def) };
    },
    limitResetAt(credentialId) {
      const resets = ctx.store
        .windows(credentialId)
        .flatMap((w) =>
          w.used !== null && w.used >= 1 && w.resets_at !== null && w.resets_at > ctx.clock.now()
            ? [w.resets_at]
            : [],
        );
      return resets.length === 0 ? null : Math.min(...resets);
    },
  };
}
