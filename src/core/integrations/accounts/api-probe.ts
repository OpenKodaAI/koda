import type { ConnectionTransport } from '../../provider-net';
import type { IntegrationPolicyDeps } from '../policy';
import type { NativeConnectors } from '../native';
import { invalid } from '../native/auth';
import type { IntegrationAccountDeps } from './ports';
import { load } from './views';
import { forge, originOf } from './destination';
import { probeNotion } from './notion';

interface Probe extends Pick<IntegrationAccountDeps, 'catalogue' | 'db' | 'secrets'> {
  transport: ConnectionTransport;
  native: Pick<NativeConnectors, 'probeApi'>;
}
export function createApiProbe(deps: Probe): IntegrationPolicyDeps['probeApi'] {
  return async ({ accountId, id, ref, signal }) => {
    const account = load(deps.db, accountId, id);
    if (account.status !== 'connected') invalid();
    const current = signal ?? new AbortController().signal;
    current.throwIfAborted();
    const resolve = (targetOrigin: string) => deps.secrets.store.resolve(ref, { targetOrigin });
    if (id === 'notion')
      return probeNotion(deps.transport, resolve('https://api.notion.com'), current);
    if (!forge(id)) return invalid();
    const entry = deps.catalogue.get(id);
    const host = entry.native?.apiHosts[0];
    const methodIndex = entry.auth.findIndex((method) => method.type === 'token');
    if (!host || methodIndex < 0) return invalid();
    const configuredOrigin = account.base_url ? originOf(account.base_url) : undefined;
    const origin = configuredOrigin ?? originOf('https://' + host);
    const user = await deps.native.probeApi({
      integrationId: id,
      accountId,
      configuredOrigin,
      methodIndex,
      token: resolve(origin),
      signal: current,
    });
    return { externalId: user.externalId, scopes: user.scopes ?? [], allowedOrigins: [origin] };
  };
}
