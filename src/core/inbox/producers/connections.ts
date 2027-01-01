import type { WriteTx } from '../../db';
import type { InboxWriter } from '../ports';
import type { ConsumedEvent } from './events';

type Failure = Extract<ConsumedEvent, { name: `integration.${string}` | `mcp.${string}` }>;

export function accountNotice(
  tx: WriteTx,
  { integrationId, accountId }: { integrationId: string; accountId: string },
  state: 'expired' | 'error' | 'connected',
  reason: string,
) {
  const account = tx.conn
    .prepare(
      `select name from integration_accounts where integration_id=? and id=? and status=?
       and status_reason!='unreachable' and status_reason=?`,
    )
    .pluck()
    .get(integrationId, accountId, state, reason);
  if (typeof account !== 'string') return;
  return {
    titleParams: { integration: integrationId, account },
    href:
      '/integrations?' + new URLSearchParams({ integration: integrationId, account: accountId }),
  };
}

// A run can resolve its decision before the durable cursor catches up.
function hasSignIn(tx: WriteTx, href: string, seq: number) {
  return tx.conn
    .prepare(
      `select 1 from inbox_items where href=? and kind='decision'
    and title_key in ('mcp.auth_required','integrations.account_expired')
    and (event_seq>=? or resolved_option_id is null) limit 1`,
    )
    .get(href, seq);
}

function serverFailure(
  tx: WriteTx,
  event: Extract<Failure, { name: 'mcp.auth_required' | 'mcp.server_failed' }>,
) {
  const auth = event.name === 'mcp.auth_required';
  // Managed rejection already produced an account event in the grant transaction.
  if (auth && event.payload.integrationAccountId) return;
  const { serverId } = event.payload;
  if (!serverId) return;
  const href = '/integrations?mcp=' + encodeURIComponent(serverId);
  if (auth && hasSignIn(tx, href, event.seq)) return;
  const server = tx.conn
    .prepare(
      `select name from mcp_servers where id=? and
      (?=0 or exists (select 1 from mcp_oauth_grants where server_id=mcp_servers.id and status='expired'))`,
    )
    .pluck()
    .get(serverId, Number(auth));
  if (typeof server !== 'string') return;
  return {
    titleKey: auth ? 'inbox.mcp_auth_required' : 'inbox.mcp_failed',
    titleParams: { server },
    href,
    coalesceKey: (auth ? 'mcp-auth:' : 'mcp:') + serverId,
  };
}

function failureItem(tx: WriteTx, event: Failure) {
  switch (event.name) {
    case 'integration.account_expired':
    case 'integration.account_error': {
      const expired = event.name === 'integration.account_expired';
      const { reason, accountId } = event.payload;
      const stored =
        reason === 'integrations.scope_missing'
          ? 'missing_scope'
          : reason.replace(/^integrations\./, '');
      const link = accountNotice(tx, event.payload, expired ? 'expired' : 'error', stored);
      if (!link || (expired && hasSignIn(tx, link.href, event.seq))) return;
      return {
        ...link,
        titleKey: expired ? 'inbox.account_expired' : 'inbox.account_error',
        coalesceKey: 'account:' + accountId,
      };
    }
    case 'mcp.runtime_failed': {
      const { kind } = event.payload;
      return {
        titleKey: 'inbox.mcp_runtime_failed',
        titleParams: { kind },
        href: '/integrations',
        coalesceKey: 'mcp-runtime:' + kind,
      };
    }
    case 'mcp.auth_required':
    case 'mcp.server_failed':
      return serverFailure(tx, event);
  }
}

export function connectionFailure(inbox: InboxWriter, tx: WriteTx, event: Failure) {
  const item = failureItem(tx, event);
  if (!item) return;
  inbox.add({ ...item, kind: 'failed', at: event.at, eventSeq: event.seq }, tx);
}
