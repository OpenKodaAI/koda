import { isDeepStrictEqual } from 'node:util';
import * as z from 'zod';
import type { Db } from '../../db';
import { KodaError } from '../../kernel';
import type { AuthOwner, McpAuthTarget } from '../../mcp';

const snapshot = z.strictObject({
  integration: z.string().nullable(),
  external: z.string().nullable(),
  region: z.string().nullable(),
  base: z.string().nullable(),
  generation: z.string(),
  issuer: z.string(),
});
export const required = () => new KodaError('mcp.auth_required');
export function ownerKey(owner: AuthOwner) {
  return 'serverId' in owner ? 'server:' + owner.serverId : 'account:' + owner.accountId;
}

export function bindPeer(db: Db, target: McpAuthTarget) {
  const { peer, owner } = target;
  if (!peer) throw required();
  const { serverId, configHash } = peer;
  const accountId = 'accountId' in owner ? owner.accountId : null;
  if ('serverId' in owner && owner.serverId !== serverId) throw required();
  const resource = URL.parse(target.resource)?.href;
  if (!resource) throw required();
  const query = db.conn.prepare(`
    select a.integration_id as integration,a.external_id as external,a.region,a.base_url as base,
      g.id as generation,g.issuer
    from mcp_servers s left join integration_accounts a on a.id=s.integration_account_id
    join mcp_oauth_grants g on (a.id is null and g.server_id=s.id)
      or (a.id=g.integration_account_id and a.grant_id=g.id)
    where s.id=? and s.config_hash=? and s.consented_hash=s.config_hash and s.enabled=1
      and s.auth_kind='oauth' and s.transport='http' and s.integration_account_id is ?
      and g.status in ('valid','expired')`);
  const current = () => snapshot.safeParse(query.get(serverId, configHash, accountId)).data;
  const initial = current();
  if (!initial) throw required();
  const key = ownerKey(owner);
  const href =
    accountId && initial.integration
      ? '/integrations?integration=' +
        encodeURIComponent(initial.integration) +
        '&account=' +
        encodeURIComponent(accountId)
      : '/integrations?mcp=' + encodeURIComponent(serverId);
  const valid = () => isDeepStrictEqual(current(), initial);
  return {
    key,
    href,
    valid,
    matches(next: McpAuthTarget) {
      return (
        ownerKey(next.owner) === key &&
        URL.parse(next.resource)?.href === resource &&
        (next.entry?.id ?? null) === initial.integration
      );
    },
    check(issuer: string) {
      if (issuer !== initial.issuer) throw new KodaError('mcp.oauth_issuer_mismatch');
    },
  };
}
