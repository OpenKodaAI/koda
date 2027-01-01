import { isKodaError, type KodaError } from '../../kernel';
import {
  type Account,
  account,
  apiCredential,
  canCopy,
  check,
  connected,
  forbidden,
} from './account';
import { open } from './custody';
import { credentialsOf, fieldsOf } from './lend';
import type { HostDelivery, HostLending, HostTarget, IntegrationHostDeps } from './ports';
import { reference, type Row, type Rows } from './rows';
import { deliver, inspect } from './transfer';

export function deliveries(
  deps: IntegrationHostDeps,
  rows: Rows,
  lend: Pick<HostLending, 'values' | 'apiValue'>,
) {
  const sending = new Map<string, Promise<void>>();
  async function dispatch(row: Row, signal: AbortSignal) {
    check(signal);
    if (!row.accountId || row.status !== 'push_owed') return;
    const target = { hostId: row.hostId, id: row.integrationId, accountId: row.accountId };
    const peer = inspect(deps, target, entries(row));
    // Before an automation there names it, nobody may use it.
    if (!peer.online || peer.vault !== 'ready' || !peer.scope.length) return;
    const current = account(deps, target);
    connected(current);
    const payloads =
      row.kind === 'copy'
        ? await copies(row, current, target, signal)
        : [oauth(row, current, peer.scope)];
    if (!payloads?.length) return;
    const ref = row.ref;
    for (const payload of payloads) {
      if (rows.get(row.id).status !== 'push_owed') return;
      if (!(await deliver(deps, row.hostId, payload, signal)) || signal.aborted) return;
    }
    deps.db.write((tx) => {
      const latest = rows.list().find((r) => r.id === row.id);
      if (latest?.status === 'push_owed' && latest.hostId === row.hostId && latest.ref === ref)
        rows.move(tx, latest, 'active');
    });
  }
  /** What is in the vault of the host under this record. */
  function entries({ kind, ref, integrationId: id, accountId, credential }: Row): string[] {
    if (kind === 'oauth-grant') return [ref];
    if (accountId === null) return [];
    const row = account(deps, { id, accountId });
    const api = credential === 'api' ? apiCredential(row) : undefined;
    if (credential === 'api') return api ? [api.ref] : [];
    return credentialsOf(row, fieldsOf(deps, accountId).fields).map((entry) => entry.ref);
  }
  /** A person may take the consent back, or connect the account again, while its values are read. */
  async function copies(
    row: Row,
    current: Account,
    target: HostTarget,
    signal: AbortSignal,
  ): Promise<HostDelivery[] | undefined> {
    const { id: grantId, hostId, credential } = row;
    const isApi = credential === 'api';
    const isCurrent = (now: Account) => row.ref === reference(grantId, now, hostId, credential);
    if (!(isApi || canCopy(current)) || !current.allow_on_hosts || !isCurrent(current)) forbidden();
    const values = isApi
      ? lend.apiValue(target.id, target.accountId)
      : await lend.values(target.id, target.accountId, signal);
    const latest = account(deps, target);
    const fresh = inspect(deps, target, entries(row));
    connected(latest);
    if (
      !fresh.online ||
      fresh.vault !== 'ready' ||
      !fresh.scope.length ||
      !latest.allow_on_hosts ||
      !isCurrent(latest)
    )
      return undefined;
    const { scope } = fresh;
    return values.map(({ ref, value }) => ({
      method: 'hostlink.vault.put',
      input: { kind: 'copy', grantId, ref, value, scope },
    }));
  }
  function oauth(row: Row, current: Account, scope: string[]): HostDelivery {
    const ref = row.ref;
    const grant = open(deps, row);
    if (
      grant.issuer !== current.issuer ||
      grant.resource !== current.resource ||
      grant.externalId !== current.external_id ||
      grant.clientId !== current.client
    )
      forbidden();
    return {
      method: 'hostlink.vault.put',
      input: {
        kind: 'oauth-grant',
        ref,
        scope,
        value: grant.refreshToken,
        oauth: {
          grantId: row.id,
          tokenUrl: grant.tokenUrl,
          client: grant.clientId,
          accessExpiresAt: grant.accessExpiresAt,
        },
      },
    };
  }
  function push(row: Row, signal: AbortSignal) {
    const previous = sending.get(row.id);
    if (previous) return previous;
    const job = dispatch(row, signal).finally(() => sending.delete(row.id));
    sending.set(row.id, job);
    return job;
  }
  async function renew(row: Row, signal: AbortSignal) {
    const { hostId } = row;
    const { vault, scope } = inspect(deps, row, entries(row));
    if (vault !== 'ready') {
      deps.db.write((tx) =>
        rows.move(tx, row, row.kind === 'copy' ? 'push_owed' : 'needs_reauthorize'),
      );
      return;
    }
    // The host keeps its own token of the same grant and only learns who may use it.
    if (row.status === 'active' && scope.length && deps.link?.rescoped?.(hostId, row.id, scope))
      deps.db.write((tx) => rows.move(tx, row, 'push_owed'));
    await push(rows.get(row.id), signal);
  }
  async function reconnect(hostId: string, signal: AbortSignal) {
    let failed: KodaError | undefined;
    for (const row of rows.list().filter((r) => r.hostId === hostId)) {
      check(signal);
      if (!row.accountId || !['active', 'push_owed'].includes(row.status)) continue;
      try {
        await renew(row, signal);
      } catch (error) {
        // One account that cannot travel is its own trouble. The others still get theirs.
        check(signal);
        if (!isKodaError(error)) throw error;
        failed ??= error;
      }
    }
    if (failed) throw failed;
  }
  return { push, reconnect };
}
