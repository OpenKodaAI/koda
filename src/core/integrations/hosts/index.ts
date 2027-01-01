import { KodaError } from '../../kernel';
import { account, local, reviews } from './account';
import { authorizations } from './authorize';
import type { IntegrationHostDeps, IntegrationHostManager } from './ports';
import { lending } from './lend';
import { deliveries } from './push';
import { revocations } from './revocation';
import { repository } from './rows';
import { settling } from './settle';
import { route } from './transfer';
export type * from './ports';

export function createIntegrationHosts(deps: IntegrationHostDeps): IntegrationHostManager {
  const { db, feed } = deps;
  const rows = repository(deps);
  const review = reviews(deps);
  const revoke = revocations(deps, rows);
  const lend = lending(deps, rows);
  const delivery = deliveries(deps, rows, lend);
  const auth = authorizations(deps, rows, delivery, revoke);
  const result = (id: string) => ({ value: deps.view(id), changeSeq: feed.head() });
  return {
    lending: lend,
    grants: rows.grants,
    owed: rows.owed,
    ofHost: rows.ofHost,
    reconnect: delivery.reconnect,
    settle: settling(deps, rows, revoke),
    authorizeHost: auth.authorizeHost,
    revokeHost: revoke.revokeHost,
    route: (run, signal) => route(deps, run, signal),
    cancelClient(clientId) {
      review.cancelClient(clientId);
      auth.cancel((item) => item.clientId === clientId);
    },
    revokeAccount(accountId, signal) {
      review.forget(accountId);
      auth.cancel((item) => item.accountId === accountId);
      return revoke.many(
        rows.list().filter((row) => row.accountId === accountId),
        signal,
      );
    },
    accountRemoving(tx, accountId) {
      for (const { hostId, id, accountId: owner } of rows.list())
        if (owner === accountId) deps.link?.queueDelete(tx, hostId, id);
    },
    revokeAll(signal) {
      review.clear();
      auth.cancel(() => true);
      return revoke.many(rows.list(), signal);
    },
    setAllowOnHosts(input, caller) {
      local(caller);
      const row = account(deps, input);
      if (input.allow) {
        const approval = review.review(row, caller.clientId, input.challenge);
        if (approval) return { value: approval, changeSeq: feed.head() };
      }
      review.forget(input.accountId);
      db.write((tx) => {
        tx.conn
          .prepare(
            'UPDATE integration_accounts SET allow_on_hosts=? WHERE id=? AND integration_id=?',
          )
          .run(Number(input.allow), input.accountId, input.id);
        if (!input.allow) {
          for (const grant of rows.list())
            if (grant.accountId === input.accountId && grant.kind === 'copy')
              revoke.mark(tx, grant, caller.principal);
        }
        rows.invalidate(tx, input.id);
      });
      return result(input.id);
    },
    async revokeHostGrant(input, caller) {
      local(caller);
      account(deps, input);
      const row = rows.get(input.grantId);
      if (row.accountId !== input.accountId || row.integrationId !== input.id)
        throw new KodaError('integrations.host_grant_not_found');
      await revoke.revokeHost(
        row.id,
        caller.signal ?? new AbortController().signal,
        caller.principal,
      );
      return result(input.id);
    },
    confirmHostGrantRevoked(input, caller) {
      local(caller);
      revoke.confirm(input.grantId);
      return { value: { ok: true }, changeSeq: feed.head() };
    },
  };
}
