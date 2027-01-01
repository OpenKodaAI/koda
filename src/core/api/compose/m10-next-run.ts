import type { Db } from '../../db';
import type { FactsRow } from './guardrails';

/**
 * The next run of an automation, before there is one (L24b §5.33.2). A host gets everything that
 * such a run may do and use, and it is read with the same checks as for a run that exists. So it has
 * a name, and the facts behind the name come from the automation and its agent.
 */

const PREFIX = 'next:';
export const nextRunId = (automationId: string, agentId: string) =>
  `${PREFIX}${automationId}:${agentId}`;

export function nextRunRow({ conn }: Pick<Db, 'conn'>, agentColumns: string) {
  const row = conn.prepare(
    `select null as run_id, null as conversation_id, null as root_run_id, @runId as session_id,
       1 as unattended, 'system' as initiating_principal,
       iif(t.payload_is_request = 1, 'external', 'owner') as instruction_source,
       null as run_mode, t.origin_mode_cap as mode_cap,
       iif(t.origin_mode_cap is null, null, 'origin') as mode_cap_from, null as runtime,
       null as host_id, null as automation_id, null as instruction, null as conversation_mode,
       null as worktree_id, ${agentColumns}
       from automations t, agents a where t.id = @automationId and a.id = @agentId`,
  );
  return (runId: string): FactsRow | undefined => {
    if (!runId.startsWith(PREFIX)) return undefined;
    const [automationId, agentId] = runId.slice(PREFIX.length).split(':');
    return row.get({ runId, automationId, agentId }) as FactsRow | undefined;
  };
}
