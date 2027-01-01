import { isId } from '@koda/contracts/ids';
import { connectionMeta } from '@koda/contracts/connection-meta';
import {
  IntegrationGrantViewSchema,
  type IntegrationGrantView,
} from '@koda/contracts/entities/integrations';
import type { Principal } from '@koda/contracts/principal';
import { publishEvent, type WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import type { GrantDeps, PolicyStore } from './ports';

export const table = 'integration_grants';
export const keyOf = (id: string, agentId: string) => JSON.stringify([id, agentId]);
export function agentKey(id: string) {
  if (!isId('agt', id)) throw new KodaError('agent.not_found');
  return id;
}
export const off = (agentId: string): IntegrationGrantView => ({
  agentId: agentKey(agentId),
  access: 'off',
  askFirst: true,
  replyInPlace: false,
});

export function forbid() {
  throw new KodaError('rpc.forbidden', { params: { reason: 'local_only' } });
}
export function requireAccount(db: PolicyStore['db'], id: string, accountId: string) {
  const row = db.conn
    .prepare('select 1 from integration_accounts where integration_id=? and id=?')
    .get(id, accountId);
  if (!row) throw new KodaError('integrations.account_not_found');
}
export function accounts(db: PolicyStore['db'], id: string) {
  return db.conn
    .prepare<[string], { id: string; is_default: number }>(
      'select id,is_default from integration_accounts where integration_id=? order by is_default desc,connected_at,id',
    )
    .all(id);
}
export function accessRows({ db, signing }: GrantDeps) {
  const members = db.conn
    .prepare('select agent_id from integration_account_agents where account_id=? order by agent_id')
    .pluck();
  const present = db.conn.prepare(
    'select 1 from integration_accounts where integration_id=? and id=?',
  );
  function membership(id: string, accountId: string) {
    if (!present.get(id, accountId)) return undefined;
    return { agentIds: members.all(accountId) as string[] };
  }
  function grant(id: string, agentId: string): IntegrationGrantView | undefined {
    const row = signing.effective(table, keyOf(id, agentId));
    if (row === undefined) return undefined;
    if (!row || !signing.unlocked()) return off(agentId);
    const parsed = IntegrationGrantViewSchema.safeParse({
      agentId,
      access: row.access,
      askFirst: row.ask_first !== 0,
      replyInPlace: row.reply_in_place === 1,
    });
    return parsed.success ? parsed.data : off(agentId);
  }
  function grants(id: string) {
    const ids = db.conn
      .prepare('select agent_id from integration_grants where integration_id=? order by agent_id')
      .pluck()
      .all(id) as string[];
    return ids.map((agent) => grant(id, agent) ?? off(agent));
  }
  return { membership, grant, grants };
}
export function allowedChange(
  next: IntegrationGrantView,
  current: IntegrationGrantView | undefined,
  actor: Principal,
) {
  return (
    connectionMeta['integrations.setAgentAccess'].accessFor(next, current, actor) !== 'local-only'
  );
}
export function changed({ feed }: Pick<PolicyStore, 'feed'>, tx: WriteTx, id: string) {
  return feed.append(tx, [
    { topic: 'integrations', entityId: id, op: 'upsert' },
    { topic: 'tools', entityId: null, op: 'upsert' },
  ]);
}
export function notify(
  deps: PolicyStore,
  tx: WriteTx,
  id: string,
  grant: IntegrationGrantView,
  actor: Principal,
  revise: boolean,
) {
  publishEvent(
    { domainBus: deps.bus, events: deps.events },
    tx,
    'integration.grant_changed',
    actor,
    { integrationId: id, ...grant, actor },
  );
  if (!revise) return;
  tx.conn
    .prepare('update agents set rev=rev+1, updated_at=? where id=?')
    .run(deps.clock.now(), grant.agentId);
  deps.feed.append(tx, [{ topic: 'agents', entityId: grant.agentId, op: 'upsert' }]);
}
