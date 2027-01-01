import type { WriteTx } from '../db';
import type { ImportReport } from '@koda/contracts/entities/storage';

type Conn = WriteTx['conn'];

export function resetConnections(conn: Conn, clearMcpReview: (conn: Conn) => string[]) {
  const table = conn.prepare("select 1 from sqlite_schema where type='table' and name=?");
  const found: ImportReport['disabled'] = [];
  function record(kind: string, id: string) {
    found.push({ kind, id: (id || '-').slice(0, 256), labelKey: 'storage.import.covered_reset' });
  }
  if (table.get('mcp_servers')) {
    for (const id of clearMcpReview(conn)) record('mcp_servers', id);
    conn
      .prepare(
        `UPDATE mcp_tools SET approved_hash=NULL,approved_definition_json=NULL,
 state=CASE WHEN state IN ('approved','changed') THEN 'pending' ELSE state END`,
      )
      .run();
    conn.prepare("UPDATE mcp_elicitations SET state='cancelled' WHERE state='pending'").run();
    conn.prepare('DELETE FROM mcp_registry_cache').run();
  }
  if (table.get('integration_accounts')) {
    // The account points to its grant and that grant points back to the account.
    // Unlink both within this deferred transaction, then remove shared registrations.
    const grant = table.get('mcp_oauth_grants') ? 'grant_id=NULL,' : '';
    const accounts = conn
      .prepare(
        `UPDATE integration_accounts SET
 allow_on_hosts=0,${grant}client_id=NULL,secret_ref=NULL,api_secret_ref=NULL,
 granted_scopes='',api_scopes='',status='expired',status_reason='secrets_unreadable',
 checked_at=NULL,expires_at=NULL RETURNING id`,
      )
      .pluck()
      .all() as string[];
    for (const id of accounts) record('integration_accounts', id);
  }
  for (const name of [
    'integration_connection_details',
    'integration_host_grants',
    'mcp_oauth_grants',
    'mcp_oauth_clients',
  ]) {
    if (table.get(name)) conn.prepare('DELETE FROM ' + name).run();
  }
  return found;
}
