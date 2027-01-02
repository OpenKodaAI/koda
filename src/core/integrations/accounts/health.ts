import { expiring, same, transition, rejected } from './expiry';
import { schedule } from './schedule';
import type { AccountLifetime } from './lifetime';
import { announce, complete, see, type Seen } from './complete';
import { isMcp } from './destination';
import * as z from 'zod';
import type { Principal } from '@koda/contracts/principal';
import type { IntegrationAccountView } from '@koda/contracts/entities/integrations';
import { KodaError, isKodaError } from '../../kernel';
import { reviewRegistration } from '../catalogue';
import { load, type Account } from './views';
import type { IntegrationAccountDeps as Deps } from './ports';
import { changed, activity, type ActivityInput } from './activity';
import { stored, connected } from './credentials';
import { answerWithin, bounded, unverified } from './identify';

/** The person at the vendor may not change behind the same account. */
function confirm(row: Account, { identity }: Seen) {
  if (!identity) {
    // The vendor told once who this is. An account that is out of use needs to hear it again.
    const known = !unverified(row) && row.external_id !== 'local';
    if (known && row.status !== 'connected') throw new KodaError('net.unreachable');
    return;
  }
  if (identity.externalId !== row.external_id && !unverified(row))
    throw new KodaError('integrations.account_mismatch');
  if (!row.grant_id && 'expiresAt' in identity)
    return z.int().nonnegative().safeParse(identity.expiresAt).data;
}
export function health(
  d: Deps,
  account: (id: string, accountId: string) => IntegrationAccountView,
  lifetime: AccountLifetime,
) {
  const failures = new WeakMap<AbortSignal, number>();
  const running = new Map<string, Promise<void>>();

  function failed(row: Account, error: unknown, actor: Principal) {
    if (!isKodaError(error)) throw error;
    if (!['net.unreachable', 'net.timeout'].includes(error.code))
      failures.delete(lifetime.signal(row.id));
    switch (error.code) {
      case 'integrations.account_expired':
        return transition(
          d,
          row,
          rejected.safeParse(error.messageRef.params?.reason).data ?? 'token_rejected',
          actor,
        );
      case 'integrations.account_mismatch':
      case 'mcp.auth_required':
        return transition(d, row, 'refresh_failed', actor);
      case 'vault.unreadable':
      case 'secret.not_found':
        return transition(d, row, 'secrets_unreadable', actor);
      case 'net.unreachable':
      case 'net.timeout': {
        return transportFailure(row, actor);
      }
      default:
        throw error;
    }
  }
  function transportFailure(row: Account, actor: Principal) {
    const connection = lifetime.signal(row.id);
    const attempts = (failures.get(connection) ?? 0) + 1;
    failures.set(connection, attempts);
    if (attempts >= 3 && row.status !== 'expired') {
      transition(d, row, 'unreachable', actor);
      background.checked(row.id);
    } else
      d.db.write((tx) => {
        tx.conn
          .prepare('UPDATE integration_accounts SET checked_at=? WHERE id=?')
          .run(d.clock.now(), row.id);
        changed(d.feed, tx, row.integration_id);
      });
  }
  function success(row: Account, actor: Principal, expiresAt?: number) {
    failures.delete(lifetime.signal(row.id));
    if (actor === 'system' && row.status_reason === 'sso_required') return;
    if (row.status_reason === 'vendor_auth_changed' || row.status_reason === 'missing_scope')
      return;
    const soon = !row.grant_id && expiring(d.clock.now(), expiresAt ?? row.expires_at);
    transition(d, row, soon ? 'token_expiring' : null, actor, expiresAt);
    if (row.status !== 'connected' || row.auth_method === 'device') background.checked(row.id);
  }
  async function check(row: Account, actor: Principal, signal?: AbortSignal) {
    if (lifetime.blocked(row.id)) return;
    if (row.status === 'expired' && row.status_reason === 'secrets_unreadable') return;
    const parent = lifetime.signal(row.id, signal);
    const gone = () => parent.aborted || lifetime.blocked(row.id);
    let seen: Seen | undefined;
    try {
      const details = stored(d, row);
      const limit = answerWithin(details.entry, details.method);
      seen = await bounded(d.clock, parent, limit, (s) =>
        see(d, row, details, s, background.unlocked),
      );
      const expiry = confirm(row, seen);
      if (gone() || !same(row, load(d.db, row.id))) return;
      const completed = complete(d, row, seen);
      const current = load(d.db, row.id);
      success(current, actor, expiry);
      if (completed) announce(d, current, actor);
      if (current.grant_id) lifetime.markValidated(current.id, current.grant_id);
    } catch (error) {
      if (!gone()) failed(load(d.db, row.id), error, actor);
    } finally {
      await seen?.preview?.close();
    }
    if (seen?.preview) await d.reindex?.(row.integration_id);
  }
  function once(row: Account, actor: Principal, signal?: AbortSignal) {
    const current = running.get(row.id);
    if (current) return current;
    const job = check(row, actor, signal).finally(() => running.delete(row.id));
    running.set(row.id, job);
    return job;
  }
  const background = schedule(d, lifetime, once);
  function review(accountId: string, document: unknown) {
    const row = load(d.db, accountId);
    const entry = d.catalogue.get(row.integration_id);
    const registration = d.db.conn
      .prepare('SELECT method FROM mcp_oauth_clients WHERE id=?')
      .pluck()
      .get(row.client_id);
    const result = reviewRegistration(
      entry,
      account(entry.id, row.id),
      registration === 'dcr' || registration === 'cimd' ? registration : 'registered',
      document,
    );
    if (result.action) transition(d, row, 'vendor_auth_changed', 'system');
  }
  async function callFailure(row: Account, error: KodaError) {
    if (row.integration_id === 'postgres' && error.code === 'integrations.account_expired')
      return failed(row, error, 'system');
    if (!['integrations.account_expired', 'integrations.scope_missing'].includes(error.code))
      return failed(row, error, 'system');
    if (
      error.code === 'integrations.account_expired' &&
      error.messageRef.params?.reason === 'sso_required'
    )
      failed(row, error, 'system');
    await once(row, 'system');
  }
  async function withActivity<T>(
    input: ActivityInput,
    run: () => Promise<T>,
    succeeded?: (value: T) => boolean,
  ) {
    const row = load(d.db, input.accountId, input.integrationId);
    if (row.status === 'expired') throw new KodaError('integrations.account_expired');
    const signal = lifetime.signal(row.id);
    try {
      let successful = false;
      const result = await activity(d).withActivity(
        input,
        async () => {
          const value = await run();
          signal.throwIfAborted();
          return value;
        },
        (value) => {
          successful = succeeded?.(value) ?? true;
          return successful;
        },
      );
      if (!lifetime.blocked(row.id) && same(row, load(d.db, row.id))) {
        failures.delete(signal);
        if (!successful) return result;
        d.db.write((tx) =>
          tx.conn
            .prepare('UPDATE integration_accounts SET last_used_at=? WHERE id=?')
            .run(d.clock.now(), row.id),
        );
        if (row.status_reason === 'unreachable') success(row, 'system');
      }
      return result;
    } catch (error) {
      if (isKodaError(error) && !signal.aborted) await callFailure(row, error);
      throw error;
    }
  }
  async function verify(row: Account, signal: AbortSignal) {
    if (lifetime.validatedGrant(row.id) === row.grant_id) return;
    const { entry, method } = stored(d, row);
    if (isMcp(entry, method)) return;
    await once(row, 'system', signal);
    signal.throwIfAborted();
    if (connected(d, row.id).grant_id !== row.grant_id)
      throw new KodaError('integrations.account_expired');
    if (lifetime.validatedGrant(row.id) !== row.grant_id) throw new KodaError('net.unreachable');
  }
  async function credential<T>(
    id: string,
    read: (row: Account, active: AbortSignal) => Promise<T>,
    caller?: AbortSignal,
  ) {
    const row = connected(d, id);
    const signal = lifetime.signal(id, caller);
    try {
      const data = await read(row, signal);
      signal.throwIfAborted();
      const fresh = connected(d, id);
      if (fresh.grant_id && data !== null) await verify(fresh, signal);
      return data;
    } catch (error) {
      if (
        !signal.aborted &&
        isKodaError(error) &&
        ['mcp.auth_required', 'integrations.account_expired'].includes(error.code)
      ) {
        failed(row, error, 'system');
        throw new KodaError('integrations.account_expired');
      }
      throw error;
    }
  }
  return {
    once,
    credential,
    checkIdle: background.checkIdle,
    startHealth: background.startHealth,
    review,
    withActivity,
    close: async () => {
      await Promise.all([background.close(), Promise.allSettled(running.values())]);
    },
  };
}
