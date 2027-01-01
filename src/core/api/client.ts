import { createRouterClient } from '@orpc/server';
import type { Principal } from '@koda/contracts/principal';
import type { KodaClient } from '@koda/contracts/rpc';
import type { Core } from './compose';
import { createCallInterceptor } from './interceptor';

/**
 * A typed client that calls the router in-process, through the same interceptor as the real
 * transports (access check, error mapping). Used by tests and by in-Core callers.
 */
export function createInProcessClient(
  core: Pick<Core, 'router' | 'ports' | 'guards' | 'lifecycle'>,
  principal: Principal = 'local-desktop',
  clientId = 'in-process',
): KodaClient {
  const interceptor = createCallInterceptor({
    ...core.ports,
    guards: core.guards,
    lifecycle: core.lifecycle,
  });
  const client = createRouterClient(core.router, {
    context: { principal, clientId },
    interceptors: [interceptor],
  }) satisfies Omit<KodaClient, 'test'> & Partial<Pick<KodaClient, 'test'>>;
  // Match the wire clients' static inventory. As on the wire, test methods exist only in
  // the test build. The router, rather than an in-process fallback, owns their presence.
  return client as KodaClient;
}
