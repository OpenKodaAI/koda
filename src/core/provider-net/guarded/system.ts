import { systemResolver, type HostResolver } from '../egress';
import { createTransport, type ProxyConfig } from '../transport';
import { createGuardedPush, type GuardedPush } from './guarded-push';
import { createGuardedFetch, type GuardedFetch, type GuardedFetchDeps } from './guarded-fetch';

/**
 * The production `GuardedFetch`: the system resolver and its own transport (own keep-alive pools,
 * never shared with the provider funnel), honouring `HTTPS_PROXY` / `NO_PROXY` as the Core's
 * environment gives them. `close()` drops the pooled sockets at shutdown.
 */
export function createSystemGuardedFetch(
  deps: Omit<GuardedFetchDeps, 'transport' | 'resolver'> & {
    proxy?: ProxyConfig | undefined;
    resolver?: HostResolver | undefined;
    testCa?: string | undefined;
  },
): GuardedFetch & { readonly push: GuardedPush; close(): void } {
  // `http:` hops are tunnelled through a configured proxy as well (adv-m3 tools #20).
  const transport = createTransport(deps.proxy ?? {}, {
    tunnelHttp: true,
    ca: __KODA_TEST_HOOKS__ ? deps.testCa : undefined,
  });
  const all = { ...deps, transport, resolver: deps.resolver ?? systemResolver };
  return {
    fetch: createGuardedFetch(all).fetch,
    push: createGuardedPush(all),
    close: () => transport.close(),
  };
}
