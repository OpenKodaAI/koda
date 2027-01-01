import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { check } from './account';
import { open } from './custody';
import type { IntegrationHostDeps } from './ports';
import type { Rows, Row } from './rows';

export function revocations(deps: IntegrationHostDeps, rows: Rows) {
  const active = new Map<string, Promise<boolean>>();
  function mark(tx: WriteTx, row: Row, actor: Principal) {
    if (row.status === 'revoke_owed') return;
    deps.link?.queueDelete(tx, row.hostId, row.id);
    rows.move(tx, row, 'revoke_owed', actor);
  }
  async function endpoint(row: Row, signal: AbortSignal) {
    const provider = deps.authorization;
    if (!provider || row.revocation !== 'endpoint') return false;
    try {
      const { refreshToken, clientId, tokenUrl } = open(deps, row);
      const policy = provider.policy(row.integrationId);
      if (policy?.revocation !== 'endpoint' || policy.tokenUrl !== tokenUrl) return false;
      const ok = await provider.revoke(
        { id: row.integrationId, refreshToken, clientId, tokenUrl },
        signal,
      );
      if (ok !== true) return false;
      deps.db.write((tx) => rows.move(tx, rows.get(row.id), 'revoked'));
      return true;
    } catch {
      return false;
    }
  }
  async function revokeHost(id: string, signal: AbortSignal, actor: Principal = 'system') {
    check(signal);
    const current = active.get(id);
    if (current) return current;
    const row = rows.get(id);
    deps.db.write((tx) => mark(tx, row, actor));
    const job = endpoint(row, signal).finally(() => active.delete(id));
    active.set(id, job);
    return job;
  }
  async function many(selected: Row[], signal: AbortSignal) {
    check(signal);
    deps.db.write((tx) => {
      for (const row of selected) mark(tx, row, 'system');
    });
    let complete = true;
    for (const row of selected) if (!(await revokeHost(row.id, signal))) complete = false;
    return complete;
  }
  function confirm(id: string) {
    const row = rows.get(id);
    if (row.status !== 'revoke_owed' || row.revocation === 'endpoint')
      throw new KodaError('integrations.host_grant_not_found');
    deps.db.write((tx) => rows.move(tx, row, 'revoked', 'local-desktop'));
  }
  return { revokeHost, confirm, many, mark };
}
