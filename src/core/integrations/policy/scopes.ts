import { isId, type Id } from '@koda/contracts/ids';
import type { Principal } from '@koda/contracts/principal';
import type { KodaInputs } from '@koda/contracts/rpc';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import { publishEvent, type WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { tokens, oauth } from './eligible';
import type { PolicyStore } from './ports';
import { changed, forbid } from './store';

function findScope(deps: PolicyStore, id: string, scopeId: string) {
  const scope = deps.catalogue.get(id).scopes.find((s) => s.id === scopeId);
  if (!scope) throw new KodaError('integrations.scope_missing', { params: { scope: scopeId } });
  return scope;
}
interface Account {
  id: string;
  granted_scopes: string;
  auth_method: string;
  status_reason: string | null;
}
function invalidate(
  deps: PolicyStore,
  tx: WriteTx,
  id: string,
  actor: Principal,
  required: string[],
) {
  const rows = tx.conn
    .prepare<[string], Account>(
      'select id,granted_scopes,auth_method,status_reason from integration_accounts where integration_id=? order by is_default desc,connected_at,id',
    )
    .all(id);
  const missing: Id<'acc'>[] = [];
  const publisher = { events: deps.events, domainBus: deps.bus };
  for (const row of rows) {
    if (!isId('acc', row.id)) throw new KodaError('integrations.account_not_found');
    const link = { integrationId: id, accountId: row.id, actor };
    publishEvent(publisher, tx, 'integration.scopes_changed', actor, link);
    const held = tokens(row.granted_scopes);
    if (!oauth(row.auth_method) || required.every((s) => held.has(s))) continue;
    missing.push(row.id);
    if (row.status_reason === 'missing_scope' || row.status_reason === 'secrets_unreadable')
      continue;
    tx.conn
      .prepare(
        "update integration_accounts set status='expired',status_reason='missing_scope' where id=?",
      )
      .run(row.id);
    publishEvent(
      publisher,
      tx,
      'integration.account_expired',
      actor,
      { ...link, reason: 'integrations.scope_missing' },
      { entityKind: 'account', entityId: row.id },
    );
  }
  return missing;
}
export function scopeCommands(deps: PolicyStore) {
  const select = deps.db.conn
    .prepare('select enabled from integration_scope_policy where integration_id=? and scope_id=?')
    .pluck();
  function scopeEnabled(id: string, scopeId: string) {
    const scope = findScope(deps, id, scopeId);
    const value = select.get(id, scopeId);
    return value === undefined ? scope.defaultEnabled : value === 1;
  }
  async function setScopeEnabled(
    input: KodaInputs['integrations']['setScopeEnabled'],
    caller: ConnectionCaller,
  ) {
    const { id, scopeId, enabled } = input;
    if (enabled && caller.principal !== 'local-desktop') forbid();
    const scope = findScope(deps, id, scopeId);
    return deps.db.write((tx) => {
      if (enabled === scope.defaultEnabled)
        tx.conn
          .prepare('delete from integration_scope_policy where integration_id=? and scope_id=?')
          .run(id, scopeId);
      else
        tx.conn
          .prepare(
            'insert into integration_scope_policy(integration_id,scope_id,enabled) values(?,?,?) on conflict(integration_id,scope_id) do update set enabled=excluded.enabled',
          )
          .run(id, scopeId, Number(enabled));
      const reconsent = invalidate(
        deps,
        tx,
        id,
        caller.principal,
        enabled ? (scope.oauthScopes ?? []) : [],
      );
      return {
        value: { ...deps.view(id), ...(reconsent.length ? { reconsent } : {}) },
        changeSeq: changed(deps, tx, id),
      };
    });
  }
  function requestedScopes(id: string) {
    const scopes = deps.catalogue.get(id).scopes.filter((s) => scopeEnabled(id, s.id));
    return [...new Set(scopes.flatMap((s) => s.oauthScopes ?? []))];
  }
  return { scopeEnabled, setScopeEnabled, requestedScopes };
}
