import { FakeClock } from '../../kernel';
import { createIntegrationCatalogue } from '../catalogue';
import { createNativeConnectors, type NativeDeps } from './index';
import type { ConnectionPolicy } from '../../provider-net';
export function fixture(replies: Response[], options: Partial<NativeDeps> = {}) {
  const requests: Request[] = [];
  const policies: ConnectionPolicy[] = [];
  const clock = new FakeClock(0);
  const native = createNativeConnectors({
    clock,
    catalogue: createIntegrationCatalogue(),
    transport: {
      async send(request, policy) {
        requests.push(request);
        policies.push(policy);
        return replies.shift() ?? new Response(null, { status: 500 });
      },
    },
    ...options,
  });
  return { native, requests, policies, clock };
}
export const github = {
  integrationId: 'github',
  methodIndex: 1,
  accountId: 'acc_account',
  token: 'synthetic-token',
};
