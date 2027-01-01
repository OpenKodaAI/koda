import * as z from 'zod';
import type { Principal } from '@koda/contracts/principal';
import { changed, activity } from './activity';
import { publishEvent, type WriteTx } from '../../db';
import type { IntegrationAccountDeps as Deps } from './ports';
import { load, type Account } from './views';

const week = 7 * 86400000;
export function expiring(now: number, expiresAt: number | null) {
  return expiresAt !== null && expiresAt <= now + week;
}
export function recordExpiry(
  d: Deps,
  tx: WriteTx,
  integrationId: string,
  accountId: string,
  expiresAt: number | undefined,
  previous: Account | undefined,
) {
  if (expiresAt === undefined) return;
  const reason = expiring(d.clock.now(), expiresAt) ? 'token_expiring' : null;
  tx.conn
    .prepare('UPDATE integration_accounts SET expires_at=?,status_reason=? WHERE id=?')
    .run(expiresAt, reason, accountId);
  if (reason && (previous?.status_reason !== reason || previous.expires_at !== expiresAt))
    d.notify(tx, { integrationId, accountId, reason });
}
export const rejected = z.enum([
  'sso_required',
  'suspended',
  'cli_logged_out',
  'token_rejected',
  'refresh_failed',
]);
type Reason =
  | z.infer<typeof rejected>
  | 'vendor_auth_changed'
  | 'unreachable'
  | 'token_expiring'
  | 'secrets_unreadable'
  | null;
function status(reason: Reason) {
  if (!reason || reason === 'token_expiring') return 'connected';
  return ['cli_logged_out', 'token_rejected', 'refresh_failed'].includes(reason)
    ? 'expired'
    : 'error';
}
export function same(a: Account, b: Account) {
  return (
    a.secret_ref === b.secret_ref &&
    a.grant_id === b.grant_id &&
    a.auth_method === b.auth_method &&
    a.external_id === b.external_id
  );
}
type StateDeps = Pick<Deps, 'db' | 'clock' | 'feed' | 'ids' | 'events' | 'domainBus'>;

export function expireAccountGrant(d: StateDeps, tx: WriteTx, accountId: string, grantId: string) {
  const current = load(d.db, accountId);
  if (current.grant_id !== grantId || current.status === 'expired') return;
  changeState(d, tx, current, 'refresh_failed', 'system');
}

export function transition(
  d: Deps,
  row: Account,
  reason: Reason,
  actor: Principal,
  expiresAt?: number,
) {
  const { integration_id: integrationId, id: accountId } = row;
  d.db.write((tx) => {
    const current = load(d.db, accountId, integrationId);
    if (!same(current, row)) return;
    if (changeState(d, tx, current, reason, actor, expiresAt) && reason && reason !== 'unreachable')
      d.notify(tx, { integrationId, accountId, reason });
  });
}

function changeState(
  d: StateDeps,
  tx: WriteTx,
  current: Account,
  reason: Reason,
  actor: Principal,
  expiresAt?: number,
) {
  const { integration_id: integrationId, id: accountId } = current;
  const next = status(reason);
  tx.conn
    .prepare(
      'UPDATE integration_accounts SET status=?,status_reason=?,checked_at=?,expires_at=coalesce(?,expires_at) WHERE id=?',
    )
    .run(next, reason, d.clock.now(), expiresAt ?? null, accountId);
  changed(d.feed, tx, integrationId);
  if (current.status === next && current.status_reason === reason) return false;
  const link = { integrationId, accountId, actor };
  if (next !== 'connected') {
    publishEvent(
      d,
      tx,
      next === 'expired' ? 'integration.account_expired' : 'integration.account_error',
      actor,
      {
        ...link,
        reason: 'integrations.' + reason,
      },
    );
    if (reason === 'refresh_failed') activity(d).system(tx, link, 'refresh_failed', 'failure');
  }
  return true;
}
