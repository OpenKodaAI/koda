import { isDeepStrictEqual } from 'node:util';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import type { KodaInputs } from '@koda/contracts/rpc';
import type { Principal } from '@koda/contracts/principal';
import { KodaError } from '../../kernel';
import type { GrantDeps } from './ports';
import { accessRows, changed, forbid, off, requireAccount } from './store';
import { applyPlans, changes, plan, reserve, snapshot, type GrantPlan } from './change';
import { removal } from './removal';

function membershipPlans(
  deps: GrantDeps,
  id: string,
  accountId: string,
  current: string[],
  next: string[],
  actor: Principal,
) {
  const removed = current.filter((agent) => !next.includes(agent));
  const added = next.filter((agent) => !current.includes(agent));
  if (added.length && actor !== 'local-desktop') forbid();
  return [...removed, ...added].map((agentId) => {
    const before = snapshot(deps, id, agentId);
    const grant = before.current ?? off(agentId);
    const links = before.links.filter((key) => key !== accountId);
    const joining = added.includes(agentId);
    if (joining) links.push(accountId);
    if (!joining && links.length) return { before, grant, actor, target: links, write: false };
    const first = joining && grant.access === 'off';
    const target = first ? { ...off(agentId), access: 'read' as const } : grant;
    return plan(before, links.length ? target : off(agentId), actor, links.sort());
  });
}
export function grantCommands(deps: GrantDeps) {
  const rows = accessRows(deps);
  async function commit(id: string, plans: GrantPlan[], check: () => void) {
    const ticket = await reserve(deps, changes(plans));
    return deps.db.write((tx) => {
      check();
      applyPlans(
        deps,
        tx,
        plans,
        ticket
          ? (table, key, values, writer) => deps.signing.macOf(table, key, values, writer, ticket)
          : null,
        true,
      );
      return changed(deps, tx, id);
    });
  }
  async function setAgentAccess(
    input: KodaInputs['integrations']['setAgentAccess'],
    caller: ConnectionCaller,
  ) {
    const { id, agentId, access, askFirst } = input;
    deps.catalogue.get(id);
    const before = snapshot(deps, id, agentId);
    const replyInPlace = input.replyInPlace ?? before.current?.replyInPlace ?? false;
    const next = plan(
      before,
      { agentId: before.agentId, access, askFirst, replyInPlace },
      caller.principal,
    );
    const changeSeq = await commit(id, [next], () => {});
    return { value: { ...deps.view(id), grants: rows.grants(id) }, changeSeq };
  }
  async function setAccountAgents(
    input: KodaInputs['integrations']['setAccountAgents'],
    caller: ConnectionCaller,
  ) {
    const { id, accountId } = input;
    const next = [...new Set(input.agentIds)];
    if (deps.catalogue.get(id).kind === 'bridge' && next.length > 1)
      throw new KodaError('integrations.bridge_single_agent');
    requireAccount(deps.db, id, accountId);
    const current = rows.membership(id, accountId)?.agentIds ?? [];
    const plans = membershipPlans(deps, id, accountId, current, next, caller.principal);
    const changeSeq = await commit(id, plans, () => {
      if (!isDeepStrictEqual(rows.membership(id, accountId)?.agentIds, current))
        throw new KodaError('db.conflict');
    });
    return { value: deps.view(id), changeSeq };
  }
  return { ...rows, setAgentAccess, setAccountAgents, removeAccount: removal(deps) };
}
