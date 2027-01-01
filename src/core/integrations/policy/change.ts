import { isDeepStrictEqual } from 'node:util';
import type { IntegrationGrantView } from '@koda/contracts/entities/integrations';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../../db';
import { isKodaError, KodaError } from '../../kernel';
import type { CoveredChange } from '../../secrets';
import type { GrantDeps } from './ports';
import {
  accessRows,
  agentKey,
  accounts,
  allowedChange,
  forbid,
  keyOf,
  notify,
  off,
  table,
} from './store';

interface Row {
  access: IntegrationGrantView['access'];
  ask_first: number;
  reply_in_place: number;
  mac: string;
}
export function snapshot(deps: GrantDeps, id: string, agentId: string) {
  const key = keyOf(id, agentId);
  const conn = deps.db.conn;
  const stored = conn
    .prepare<[string], Row>(
      'select access,ask_first,reply_in_place,mac from integration_grants where grant_key=?',
    )
    .get(key);
  const current = accessRows(deps).grant(id, agentId);
  const links = conn
    .prepare(
      `select account_id from integration_account_agents l join integration_accounts a on a.id=l.account_id where a.integration_id=? and l.agent_id=? order by account_id`,
    )
    .pluck()
    .all(id, agentId) as string[];
  return {
    id,
    agentId: agentKey(agentId),
    key,
    stored,
    current,
    links,
    accounts: accounts(deps.db, id),
  };
}
type Snapshot = ReturnType<typeof snapshot>;
function columns(next: IntegrationGrantView) {
  return {
    access: next.access,
    ask_first: Number(next.askFirst),
    reply_in_place: Number(next.replyInPlace),
  };
}
function defaultLinks(before: Snapshot) {
  if (before.links.length) return before.links;
  const fallback = before.accounts.find((account) => account.is_default)?.id;
  return fallback ? [fallback] : [];
}
export function plan(
  before: Snapshot,
  next: IntegrationGrantView,
  actor: Principal,
  links?: string[],
) {
  const { agentId, current, stored } = before;
  const grant = next.access === 'off' ? off(agentId) : next;
  const selected = links ?? defaultLinks(before);
  const target = grant.access === 'off' ? [] : selected;
  const added = target.some((key) => !before.links.includes(key));
  if (actor !== 'local-desktop' && (added || !allowedChange(next, current ?? off(agentId), actor)))
    forbid();
  const write =
    !isDeepStrictEqual(grant, current ?? off(agentId)) ||
    Boolean(
      stored &&
      !isDeepStrictEqual(columns(grant), {
        access: stored.access,
        ask_first: stored.ask_first,
        reply_in_place: stored.reply_in_place,
      }),
    );
  return { before, grant, actor, target, write };
}
export type GrantPlan = ReturnType<typeof plan>;
export function changes(plans: GrantPlan[]): CoveredChange[] {
  return plans
    .filter((p) => p.write)
    .map(({ before }) => ({ table, key: before.key, op: before.stored ? 'update' : 'insert' }));
}
export async function reserve(deps: GrantDeps, rows: CoveredChange[]) {
  if (!rows.length || !deps.signing.unlocked()) return null;
  try {
    return await deps.signing.prepare(rows);
  } catch (error) {
    if (isKodaError(error) && error.code === 'vault.locked') return null;
    throw error;
  }
}
export type SignGrant = (
  table: string,
  key: string,
  values: ReturnType<typeof columns>,
  tx: WriteTx,
) => string;
function storeGrant(deps: GrantDeps, tx: WriteTx, p: GrantPlan, sign: SignGrant | null) {
  const {
    before: { id, key, agentId, stored },
    grant,
    actor,
  } = p;
  const values = columns(grant);
  if (!sign) {
    // An unverified row can only bound an overlay reduction. Never use it for authorization.
    const prior = stored
      ? {
          agentId,
          access: stored.access,
          askFirst: stored.ask_first === 1,
          replyInPlace: stored.reply_in_place === 1,
        }
      : off(agentId);
    if (!allowedChange(grant, prior, actor) || p.target.some((k) => !p.before.links.includes(k)))
      throw new KodaError('vault.locked');
    deps.signing.narrowLocked(tx, table, key, values, actor);
    return;
  }
  const mac = sign(table, key, values, tx);
  tx.conn
    .prepare(
      `insert into integration_grants(integration_id,agent_id,access,ask_first,reply_in_place,updated_at,mac) values(?,?,?,?,?,?,?)
 on conflict(integration_id,agent_id) do update set access=excluded.access,ask_first=excluded.ask_first,reply_in_place=excluded.reply_in_place,updated_at=excluded.updated_at,mac=excluded.mac`,
    )
    .run(
      id,
      agentId,
      values.access,
      values.ask_first,
      values.reply_in_place,
      deps.clock.now(),
      mac,
    );
  tx.conn.prepare('delete from guardrail_narrowings where tbl=? and row_key=?').run(table, key);
}
function syncLinks(deps: GrantDeps, tx: WriteTx, p: GrantPlan) {
  const {
    before: { links, id, agentId },
    target,
  } = p;
  for (const key of links)
    if (!target.includes(key))
      tx.conn
        .prepare('delete from integration_account_agents where account_id=? and agent_id=?')
        .run(key, agentId);
  for (const key of target) {
    if (links.includes(key)) continue;
    if (!deps.signing.unlocked()) throw new KodaError('vault.locked');
    if (
      deps.catalogue.get(id).kind === 'bridge' &&
      tx.conn.prepare('select 1 from integration_account_agents where account_id=?').get(key)
    )
      throw new KodaError('integrations.bridge_single_agent');
    tx.conn
      .prepare('insert into integration_account_agents(account_id,agent_id) values(?,?)')
      .run(key, agentId);
  }
}
export function applyPlans(
  deps: GrantDeps,
  tx: WriteTx,
  plans: GrantPlan[],
  sign: SignGrant | null,
  revise: boolean,
) {
  for (const p of plans) {
    const { id, agentId } = p.before;
    if (!tx.conn.prepare("select 1 from agents where id=? and state!='deleting'").get(agentId))
      throw new KodaError('agent.not_found');
    if (!isDeepStrictEqual(p.before, snapshot(deps, id, agentId)))
      throw new KodaError('db.conflict');
  }
  for (const p of plans) {
    if (p.write) storeGrant(deps, tx, p, sign);
    syncLinks(deps, tx, p);
    if (p.write || !isDeepStrictEqual(p.before.links, p.target))
      notify(
        deps,
        tx,
        p.before.id,
        sign ? p.grant : (p.before.current ?? off(p.grant.agentId)),
        p.actor,
        revise,
      );
  }
}
