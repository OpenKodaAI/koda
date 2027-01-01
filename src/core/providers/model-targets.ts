import type { ModelTarget, ModelTargets } from '../provider-net';
import { KodaError } from '../kernel';
import { requireConnection } from './connections';
import type { ProvidersContext } from './context';
import type { CredentialSelection } from './ports';
import { connectionOf, credentialOf, sourceOf } from './net-adapter';
import { targetOf } from './sync';
import { profileOf } from './views';

/**
 * provider-net's `ModelTargets` (M2 breakdown §3 D, one-shot gateway): a model id resolved to its
 * row, connection and the credential §5.2 selects (pin, default, rotation). The key stays a
 * `secret://` reference; provider-net resolves it at send time.
 */
export function createModelTargets(
  ctx: ProvidersContext,
  selection: CredentialSelection,
): ModelTargets {
  return {
    target(modelId, credentialId): ModelTarget {
      const row = ctx.store.model(modelId);
      if (!row) throw new KodaError('provider.model_not_found');
      if (row.enabled !== 1 || row.available !== 1) throw new KodaError('model.unavailable');
      const conn = requireConnection(ctx, row.connection_id);
      if (conn.enabled !== 1) throw new KodaError('model.unavailable');
      const base = targetOf(ctx, conn);
      const preferred = credentialId ?? conn.default_credential_id;
      const chosen =
        preferred === null
          ? null
          : selection.selectCredential(conn.id, { credentialId: preferred });
      // A routed chat has already selected its credential. Never rotate a second time.
      if (credentialId !== undefined && chosen?.id !== credentialId)
        throw new KodaError('provider.auth_failed');
      if (preferred !== null && chosen === null)
        throw new KodaError('model.unavailable', { detail: 'no usable credential' });
      const net = chosen
        ? {
            ...base,
            credentialId: chosen.id,
            credentialKind: chosen.kind,
            secret: chosen.secret,
          }
        : base;
      const connection = { ...connectionOf(net), name: conn.name, maxInFlight: conn.max_in_flight };
      return {
        modelId: row.id,
        slug: row.slug,
        profile: profileOf(row),
        connection,
        credential: chosen ? credentialOf(net) : null,
        source: sourceOf(net.credentialKind),
      };
    },
  };
}
