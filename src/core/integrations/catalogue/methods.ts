import type {
  IntegrationEntry,
  IntegrationAuthMethod,
} from '@koda/contracts/integration-catalogue';
import type { ConnectMode, ConnectMethod } from '@koda/contracts/entities/integrations';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import { integrationFields, missingClient, setupOf } from '@koda/contracts/integration-fields';
import type { IntegrationCatalogueDeps } from './ports';

export function pathDelivery(row: IntegrationEntry, method: IntegrationAuthMethod) {
  if (row.kind === 'remote-mcp' && row.native && method.type !== 'oauth-mcp') return 'm6';
  return row.delivery;
}

async function unavailable(
  row: IntegrationEntry,
  auth: IntegrationAuthMethod,
  deps: IntegrationCatalogueDeps,
  mode: ConnectMode,
  caller: ConnectionCaller,
) {
  if (!deps.ready?.has(row.id) && pathDelivery(row, auth) > (deps.delivery ?? 'm5'))
    return 'integrations.delivery_pending';
  if (mode.kind === 'add' && !row.multiAccount) return 'integrations.method_unavailable';
  if (auth.type === 'cli') return cliReason(auth.binary, deps, mode, caller);
  if (missingClient(row.id, auth)) return 'integrations.registration_missing';
  return;
}

async function cliReason(
  binary: 'gh' | 'glab',
  deps: IntegrationCatalogueDeps,
  mode: ConnectMode,
  caller: ConnectionCaller,
) {
  if (caller.principal === 'local-desktop' && !caller.signal?.aborted) {
    try {
      if (await deps.cliAvailable?.(binary, mode, caller)) return;
    } catch {
      /* Failed login probes must leave the PAT path available. */
    }
  }
  return 'integrations.cli_missing';
}

export function methodsFor(
  row: IntegrationEntry,
  deps: IntegrationCatalogueDeps,
  mode: ConnectMode,
  caller: ConnectionCaller,
): Promise<ConnectMethod[]> {
  return Promise.all(
    row.auth.map(async (auth, index) => {
      const reason = await unavailable(row, auth, deps, mode, caller);
      const method: ConnectMethod = {
        type: auth.type,
        available: !reason,
        guideUrl: auth.guideUrl,
        fields: integrationFields(row.id, auth),
        ...setupOf(row.id, auth),
      };
      if (reason) method.reason = { key: reason };
      else if (row.verifiedMethod === index) method.preferred = true;
      else if (row.verifiedMethod !== undefined || row.verification !== 'verified')
        method.reason = { key: 'integrations.unverified_notice' };
      if ('manifest' in auth && auth.manifest) method.manifest = auth.manifest;
      if ('scopes' in auth && auth.scopes) method.scopes = [...auth.scopes];
      return method;
    }),
  );
}
