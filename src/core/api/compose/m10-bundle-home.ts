import * as z from 'zod';
import type { BundleMcpTool, HomeGrants, RunBundleV1 } from '@koda/contracts/link/run-bundle';
import type { Db } from '../../db';

/**
 * What a run on a host may ask this desktop for (L24b §2.4, §3.2): the things of its own agent. It
 * is all from the rows of this desktop. Whether a call may happen is decided when it comes.
 */

const Ids = z.array(z.string());
const MOST = 1_000;

export function bundleHome(db: Db) {
  const ids = (sql: string) => {
    const found = db.conn.prepare(`${sql} limit ${MOST}`).pluck();
    return (...of: string[]) => Ids.parse(found.all(...of));
  };
  const knowledge = db.conn
    .prepare(
      "select id from knowledge_items where agent_id = ? and status <> 'deleting' limit 10000",
    )
    .pluck();
  const skills = ids("select id from skills where agent_id = ? and state <> 'deleted' order by id");
  const routines = ids('select id from automations where agent_id = ? order by id');
  // The ones that may leave come first, because the list is short. The others are in it so that the
  // answer for them says what the person can change (L23 §5.11).
  const signIns = (agentId: string) =>
    Ids.parse(entries.all(agentId)).map((id) => `secret://${id}`);
  const entries = db.conn
    .prepare(
      `select id from secrets where kind = 'login' and status = 'ok'
         and (requested_by_agent is null or requested_by_agent = ?)
       order by allow_on_hosts desc, id limit 256`,
    )
    .pluck();
  const task = db.conn.prepare('select task_id from conversations where id = ?').pluck();
  // A worker has a conversation of its own, and the people of its channel are those of its caller.
  const members = ids(
    `with recursive up(id) as (values (?) union
       select c.parent_conversation_id from up join conversations c on c.id = up.id
        where c.origin = 'worker' and c.parent_conversation_id is not null)
     select distinct m.agent_id from up join conversation_members m on m.conversation_id = up.id`,
  );
  const caller = db.conn.prepare(
    `select r.parent_run_id as parentRunId, r.root_run_id as rootRunId, h.caller_call_id as callId,
       r.depth, r.chain_depth as chainDepth
       from host_runs h join runs r on r.id = h.run_id
       join host_runs p on p.run_id = r.parent_run_id and p.host_id = h.host_id
      where h.run_id = ? and h.kind = 'worker' and h.caller_call_id is not null`,
  );

  return {
    /** The task that a conversation is about, and the agents whose work it can ask for. */
    about(conversationId: string, agentId: string): { taskId?: string; workers: string[] } {
      const taskId = task.get(conversationId);
      return {
        ...(typeof taskId === 'string' ? { taskId } : {}),
        workers: members(conversationId).filter((id) => id !== agentId),
      };
    },
    grants({
      agentId,
      taskId,
      workers,
      tools,
      carried,
      mcpTools,
    }: {
      agentId: string;
      taskId?: string;
      workers: readonly string[];
      tools: readonly string[];
      /** The skills that travel with the run. */
      carried: readonly string[];
      /** What the bundle offers of MCP servers and integrations. */
      mcpTools: readonly BundleMcpTool[];
    }): HomeGrants {
      const servers = new Map<string, string[]>();
      for (const { via, serverId, name } of mcpTools)
        if (via === 'home') servers.set(serverId, [...(servers.get(serverId) ?? []), name]);
      return {
        tools: [...tools],
        memoryAgentId: agentId,
        knowledgeItemIds: Ids.parse(knowledge.all(agentId)),
        ...(taskId === undefined ? {} : { taskId }),
        skillIds: [...new Set([...carried, ...skills(agentId)])].slice(0, MOST),
        routineIds: routines(agentId),
        workerAgentIds: [...workers],
        mcp: [...servers].map(([serverId, names]) => ({ serverId, tools: names })),
        vaultEntries: signIns(agentId),
      } as HomeGrants;
    },
    /** Set for a worker that a run of the same host waits for (R4980). */
    worker: (runId: string) => caller.get(runId) as RunBundleV1['run']['worker'],
  };
}
