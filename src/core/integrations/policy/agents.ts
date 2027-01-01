import { isDeepStrictEqual } from 'node:util';
import type { IntegrationGrants, ToolGrant } from '../../agents';
import { KodaError } from '../../kernel';
import { applyPlans, changes, plan, reserve, snapshot, type SignGrant } from './change';
import type { GrantDeps } from './ports';
import { accessRows, changed, off } from './store';

export function agentGrants(deps: GrantDeps): IntegrationGrants {
  const rows = accessRows(deps);
  const known = new Set(deps.catalogue.entries().map((e) => e.id));
  function listOf(agentIds: readonly string[]) {
    const stored = deps.db.conn
      .prepare(
        `select agent_id agentId, integration_id integrationId from integration_grants
          where agent_id in (select value from json_each(?)) order by integration_id`,
      )
      .all(JSON.stringify(agentIds)) as { agentId: string; integrationId: string }[];
    const lists = new Map<string, ToolGrant[]>();
    for (const { agentId, integrationId } of stored) {
      if (!known.has(integrationId)) continue;
      // Each grant is read through its signature.
      const current = rows.grant(integrationId, agentId) ?? off(agentId);
      const list = lists.get(agentId) ?? [];
      lists.set(agentId, list);
      list.push({ integrationId, access: current.access, requiresApproval: current.askFirst });
    }
    return lists;
  }
  const list = (agentId: string) => listOf([agentId]).get(agentId) ?? [];
  return {
    list,
    listOf,
    isKnownIntegration: (id) => known.has(id),
    plan(agentId, tools, actor, copyFrom) {
      const source = () =>
        copyFrom ? list(copyFrom).map((g) => snapshot(deps, g.integrationId, copyFrom)) : [];
      const original = source();
      const plans = tools.map((tool) => {
        const id = tool.integrationId;
        const before = snapshot(deps, id, agentId);
        const copied = original.find((s) => s.id === id);
        const bridge = copied && deps.catalogue.get(id).kind === 'bridge';
        const next =
          bridge || tool.access === 'off'
            ? off(agentId)
            : {
                agentId: before.agentId,
                access: tool.access,
                askFirst: tool.requiresApproval,
                replyInPlace:
                  copied?.current?.replyInPlace ?? before.current?.replyInPlace ?? false,
              };
        return plan(before, next, actor, copied?.links);
      });
      const keys = changes(plans);
      let sign: SignGrant | null = null;
      return {
        changes: keys,
        async prepare(withAgent) {
          const ticket = withAgent
            ? await deps.signing.prepare([...keys, { table: 'agents', key: agentId, op: 'update' }])
            : await reserve(deps, keys);
          if (ticket)
            sign = (table, key, values, tx) => deps.signing.macOf(table, key, values, tx, ticket);
          return ticket;
        },
        apply(tx, shared) {
          if (!isDeepStrictEqual(source(), original)) throw new KodaError('db.conflict');
          applyPlans(deps, tx, plans, shared ? shared.sign.bind(shared) : sign, false);
          for (const p of plans)
            if (p.write || !isDeepStrictEqual(p.target, p.before.links))
              changed(deps, tx, p.before.id);
        },
      };
    },
  };
}
