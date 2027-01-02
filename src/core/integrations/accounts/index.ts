import { AccountLifetime } from './lifetime';
import { ConnectModeSchema } from '@koda/contracts/entities/integrations';
import { activity } from './activity';
import { connect } from './adoption';
import { copied } from './copied';
import { context, prepare } from './credentials';
import { forgeCredential } from './forge';
export { bindGitAccount } from './forge';
import { authorizationTarget } from './oauth';
import { connections, local, unavailable } from './flow';
import { health } from './health';
import { removals, setDefault } from './remove';
import { load, projections } from './views';
import type { IntegrationAccountDeps, AccountManager } from './ports';
export type * from './ports';
export { expireAccountGrant } from './expiry';
export type { ActivityInput } from './activity';

export function createIntegrationAccounts(
  d: IntegrationAccountDeps,
): AccountManager & Pick<ReturnType<typeof health>, 'startHealth'> {
  const lifetime = new AccountLifetime();
  const { list, view, account } = projections(d);
  const history = activity(d);
  const flows = connections(d, (input, flow) => connect(d, input, flow, lifetime));
  const clipboard = copied(d);
  const checks = health(d, account, lifetime);
  const { remove, revokeAll } = removals(d, lifetime, flows.cancelIntegration);
  const result = <T>(value: T) => ({ value, changeSeq: d.feed.head() });
  return {
    list,
    view,
    account,
    listActivity: history.list,
    async accountDraft({ integrationId: id, accountId }, caller) {
      local(caller);
      const draft = await prepare(
        d,
        {
          id,
          method: 'oauth-mcp',
          mode: accountId ? { kind: 'reconnect', accountId } : { kind: 'new' },
        },
        { caller, signal: caller.signal ?? new AbortController().signal },
      );
      if (draft.method.type !== 'oauth-mcp') throw unavailable();
      return authorizationTarget(d, draft, draft.method);
    },
    async get({ id }, caller) {
      const methods = await d.catalogue.methods(id, { kind: 'new' }, caller);
      const result = { ...view(id), methods, grants: d.policy.grants(id) };
      if (caller.principal !== 'local-desktop' || !d.owedHostGrants) return result;
      const attached = new Set(
        result.accounts.flatMap((a) => a.grantsOnHosts?.map((g) => g.id) ?? []),
      );
      const owedHostGrants = d
        .owedHostGrants()
        .filter((g) => g.integrationId === id && g.status === 'revoke_owed' && !attached.has(g.id))
        .map((g) => ({ ...g, status: 'revoke_owed' as const }));
      return { ...result, owedHostGrants };
    },
    async connectMethods({ id, mode }, caller) {
      local(caller);
      if (mode.kind === 'reconnect') load(d.db, mode.accountId, id);
      return d.catalogue.methods(id, ConnectModeSchema.parse(mode), caller);
    },
    takeCopied: clipboard.takeCopied,
    startConnect: flows.startConnect,
    cancelConnect: flows.cancelConnect,
    nameAccount: flows.nameAccount,
    connectFlow: flows.connectFlow,
    cancelClient(clientId) {
      clipboard.forget(clientId);
      return flows.cancelClient(clientId);
    },
    async setDefaultAccount({ id, accountId }, caller) {
      d.db.write((tx) => setDefault(d, tx, id, accountId, caller.principal));
      await d.reindex?.(id);
      return result(view(id));
    },
    async disconnectAccount({ id, accountId }, caller) {
      await remove(id, accountId, caller);
      return result(view(id));
    },
    async disconnectAll({ id }, caller) {
      flows.cancelIntegration(id);
      for (const row of view(id).accounts) await remove(id, row.id, caller);
      return result(view(id));
    },
    async checkAccount({ id, accountId }, caller) {
      await checks.once(load(d.db, accountId, id), caller.principal, caller.signal);
      return result(account(id, accountId));
    },
    activeSignal: (id, caller) => lifetime.signal(id, caller),
    async nativeContext(id, signal) {
      return checks.credential(id, (row, active) => context(d, row, active), signal);
    },
    async getForgeCredential(input, caller) {
      return checks.credential(
        input.accountId,
        (_row, active) => forgeCredential(d, input, active),
        caller,
      );
    },
    checkIdle: checks.checkIdle,
    startHealth: checks.startHealth,
    review: checks.review,
    withActivity: checks.withActivity,
    revokeAll,
    async close() {
      lifetime.close();
      d.postgres?.close();
      await Promise.all([flows.close(), checks.close()]);
    },
  };
}
export { accountBinding } from './binding';
export { notionIdentity } from './notion';
export { createApiProbe } from './api-probe';
