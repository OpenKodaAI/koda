import type { createIntegrationPolicy, PolicyTool } from '../../integrations';
import type { Db } from '../../db';

/**
 * L09 step 24 (L19 §5.4): a worker may hold a grant that the agents behind it do not hold. Its own
 * grant still decides what it may do; the first time around a person says whether it may do it for
 * them. Reads nothing but the runs above the caller, so a direct run borrows nothing.
 */

type Policy = Pick<ReturnType<typeof createIntegrationPolicy>, 'expose'>;

export function borrowedGrant(db: Db, policy: Policy) {
  const callers = db.conn
    .prepare(
      `with recursive above(id, agent_id, principal, parent, n) as (
         select id, agent_id, initiating_principal, parent_run_id, 0 from runs where id = @run
         union all
         select r.id, r.agent_id, r.initiating_principal, r.parent_run_id, n + 1
           from runs r join above on r.id = above.parent where n < 16)
       select agent_id from above
       union
       select substr(principal, 7) from above where principal like 'agent:%'`,
    )
    .pluck();
  return (runId: string | null | undefined, tool: PolicyTool, accountId: string): boolean => {
    if (!runId) return false;
    const agents = callers.all({ run: runId }) as string[];
    return agents.some(
      (agentId) =>
        agentId !== tool.agentId &&
        !policy.expose({ ...tool, agentId, pinnedAccountId: accountId }),
    );
  };
}
