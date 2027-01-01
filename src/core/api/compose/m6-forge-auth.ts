import type { ForgeDeps } from '../../forge';
import { authorizeNative, type AccountManager, type NativeDeps } from '../../integrations';
import { KodaError } from '../../kernel';
import { forgeOrigin } from './m5-knowledge-helper';

export function forgeAuthorization(
  d: NativeDeps,
  accounts: Pick<AccountManager, 'nativeContext' | 'checkAccount'>,
  verify: (id: string, signal: AbortSignal) => Promise<void>,
): ForgeDeps['authorize'] {
  return async (target, signal) => {
    signal.throwIfAborted();
    await verify(target.repoId, signal);
    signal.throwIfAborted();
    const ctx = await accounts.nativeContext(target.accountId, signal);
    if (ctx.accountId !== target.accountId || ctx.integrationId !== target.provider)
      throw new KodaError('integrations.account_expired');
    const origin =
      target.provider === 'bitbucket'
        ? 'https://bitbucket.org'
        : forgeOrigin(ctx.integrationId, ctx.configuredOrigin);
    if (
      origin !== 'https://' + target.host ||
      (target.provider === 'bitbucket' && ctx.configuredOrigin !== undefined)
    )
      throw new KodaError('integrations.account_expired');
    const active = ctx.signal ? AbortSignal.any([signal, ctx.signal]) : signal;
    active.throwIfAborted();
    const auth = await authorizeNative(d, ctx, active);
    active.throwIfAborted();
    async function verifyExpiry() {
      active.throwIfAborted();
      const { value } = await accounts.checkAccount(
        { id: ctx.integrationId, accountId: ctx.accountId },
        { principal: 'system', clientId: 'forge', signal: active },
      );
      return value.status === 'expired';
    }
    return {
      origin: auth.origin,
      headers: auth.headers,
      clean: auth.clean,
      signal: active,
      verifyExpiry,
    };
  };
}
