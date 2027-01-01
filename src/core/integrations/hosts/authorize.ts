import { idSchema } from '@koda/contracts/schemas/ids';
import { ConnectionFlowSchema } from '@koda/contracts/entities/connection-flows';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import { KodaError } from '../../kernel';
import { account, check, connected, local, unsupported, type Account } from './account';
import { policy, stage } from './custody';
import type { HostTarget, IntegrationHostDeps } from './ports';
import type { deliveries } from './push';
import type { revocations } from './revocation';
import { grantRef, reference, type HostCredential, type Rows, type Row } from './rows';
import { inspect } from './transfer';

/** What the host has under it does not work, or is taken back. */
const REPLACED: ReadonlySet<Row['status']> = new Set(['needs_reauthorize', 'revoke_owed']);

export function draft(
  deps: IntegrationHostDeps,
  row: Account,
  target: Pick<HostTarget, 'hostId'>,
  credential: HostCredential = 'sign-in',
): Row {
  const id = deps.ids.next('ihg');
  return {
    id,
    accountId: idSchema('acc').parse(row.accountId),
    hostId: idSchema('hst').parse(target.hostId),
    integrationId: row.entry.id,
    accountLabel: row.name + ' · ' + row.handle,
    kind: 'copy',
    status: 'push_owed',
    ref: reference(id, row, target.hostId, credential),
    credential,
    secret: null,
    revocation: 'none',
  };
}

export function authorizations(
  deps: IntegrationHostDeps,
  rows: Rows,
  delivery: ReturnType<typeof deliveries>,
  revoke: ReturnType<typeof revocations>,
) {
  const pending = new Map<string, { accountId: string; clientId: string; expires: number }>();
  function existing(target: HostTarget) {
    return rows
      .list()
      .find(
        (r) =>
          r.hostId === target.hostId &&
          r.accountId === target.accountId &&
          r.credential === 'sign-in',
      );
  }
  async function authorizeHost(target: HostTarget, caller: ConnectionCaller) {
    local(caller);
    const row = account(deps, target);
    connected(row);
    if (!row.eligible) unsupported();
    // An install that needs the account comes after it (R5123).
    if (inspect(deps, target).vault !== 'ready') unsupported();
    const provider = deps.authorization;
    if (!provider) return unsupported();
    policy(deps, row);
    const previous = existing(target);
    if (previous && !REPLACED.has(previous.status)) throw new KodaError('db.conflict');
    const key = JSON.stringify([target.accountId, target.hostId]);
    for (const [k, p] of pending) if (p.expires <= deps.clock.now()) pending.delete(k);
    const request = {
      accountId: target.accountId,
      clientId: caller.clientId,
      expires: deps.clock.now() + 15 * 60 * 1000,
    };
    pending.set(key, request);
    const record = draft(deps, row, target);
    let claimed = false;
    function verify(signal: AbortSignal) {
      check(caller.signal);
      check(signal);
      if (pending.get(key) !== request || request.expires <= deps.clock.now())
        throw new KodaError('rpc.cancelled');
      const fresh = account(deps, target);
      connected(fresh);
      const current = existing(target);
      if (
        fresh.generation !== row.generation ||
        current?.id !== previous?.id ||
        current?.status !== previous?.status ||
        inspect(deps, target).vault !== 'ready'
      )
        throw new KodaError('db.conflict');
    }
    try {
      const flow = await provider.start(target, caller, async (grant, signal) => {
        if (claimed) throw new KodaError('db.conflict');
        claimed = true;
        verify(signal);
        const staged = await stage(deps, row, record.id, target.hostId, grant);
        const next: Row = {
          ...{ ...record, ...staged, kind: 'oauth-grant' },
          ref: grantRef(record.id),
        };
        try {
          deps.db.write((tx) => {
            verify(signal);
            if (previous) {
              revoke.mark(tx, previous, 'local-desktop');
              tx.conn
                .prepare('UPDATE integration_host_grants SET account_id=NULL WHERE id=?')
                .run(previous.id);
            }
            rows.insert(tx, next);
          });
        } catch (error) {
          deps.db.write((tx) => deps.secrets.store.deleteOwned(tx, 'host', record.id, 'system'));
          throw error;
        }
        pending.delete(key);
        if (previous) await revoke.revokeHost(previous.id, signal);
        await delivery.push(next, signal);
      });
      const parsed = ConnectionFlowSchema.safeParse(flow);
      if (!parsed.success) unsupported();
      return { value: parsed.data, changeSeq: deps.feed.head() };
    } catch (error) {
      if (pending.get(key) === request) pending.delete(key);
      if (error instanceof KodaError) throw new KodaError(error.code);
      return unsupported();
    }
  }
  function cancel(match: (item: { clientId: string; accountId: string }) => boolean) {
    for (const [key, value] of pending) if (match(value)) pending.delete(key);
  }
  return { authorizeHost, cancel };
}
