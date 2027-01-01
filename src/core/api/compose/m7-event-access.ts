import type { SecretRef } from '@koda/contracts/entities/vault';
import {
  eventApiProbe,
  type AccountEventDeps,
  type IntegrationPolicyDeps,
} from '../../integrations';
import { KodaError, asKodaError } from '../../kernel';
import type { ConnectionTransport } from '../../provider-net';
import type { Secrets } from '../../secrets';
import type { buildConnections } from './m5-connections';
import { eventAccounts, type EventAccounts } from './m7-event-ports';
import type { Kernel } from './types';

/** How the account sources reach their vendors: the credentials of L16 and its guarded sockets. */

const resolver =
  (secrets: Secrets) =>
  (ref: string, targetOrigin: string): string =>
    secrets.store.resolve(ref as SecretRef, { targetOrigin });

/** A credential of several parts is one secret. Each part has to stay out of texts as well. */
const hider =
  ({ redactor }: Secrets) =>
  (accountId: string, values: readonly string[]): void =>
    redactor.prime(`api:${accountId}`, values, 'api credential');

/** `probeApi` of the policy, with the vendors whose API credential only events use (§5.13). */
export function eventProbe(
  k: Kernel,
  secrets: Secrets,
  transport: ConnectionTransport,
  otherwise: IntegrationPolicyDeps['probeApi'],
): IntegrationPolicyDeps['probeApi'] {
  const accounts = eventAccounts(k);
  const probe = eventApiProbe(
    {
      transport,
      clock: k.clock,
      externalId: accounts.externalId,
      resolve: resolver(secrets),
      hide: hider(secrets),
    },
    otherwise,
  );
  return async (input) => {
    const found = await probe(input);
    // Another credential can belong to another person. The next poll asks who it is.
    accounts.forgetActor(input.accountId);
    return found;
  };
}

export function eventAccess(
  k: Kernel,
  accounts: EventAccounts,
  secrets: Secrets,
  { accounts: manager, transport }: ReturnType<typeof buildConnections>['knowledge'],
): AccountEventDeps {
  const resolve = resolver(secrets);
  return {
    transport,
    clock: k.clock,
    credentials: {
      hasApi: accounts.hasApi,
      apiOrigins: accounts.apiOrigins,
      hide: hider(secrets),
      api(_integrationId, accountId, origin) {
        const ref = accounts.apiRef(accountId);
        if (ref === null) throw new KodaError('integrations.api_credential_required');
        return resolve(ref, origin);
      },
      async account(accountId, signal) {
        const { token } = await manager.nativeContext(accountId, signal);
        if (token === undefined) throw new KodaError('integrations.account_expired');
        return token;
      },
    },
    actors: { get: accounts.actorOf, set: accounts.setActor },
    rejected(accountId) {
      const account = accounts.get(accountId);
      if (account)
        Promise.resolve(
          manager.checkAccount(
            { id: account.integrationId, accountId },
            { principal: 'system', clientId: 'intake' },
          ),
        ).catch((error: unknown) =>
          k.logger.info('account check failed', { code: asKodaError(error).code }),
        );
    },
  };
}
