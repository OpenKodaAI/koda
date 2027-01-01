import type { Db } from '../../db';

/** Which tasks an agent finished (`stats.tasksDone`, L10 §5.6.3), read from the history. */

interface Row {
  taskId: string;
  at: number;
  /** The history entries around the move name who had the task; null when none does. */
  agentId: string | null;
}

/**
 * The newest move of each task into a done state since `since`, with the agent it had then. The
 * history names an agent only when it changes, so the assignment at the creation comes from the
 * stored event, and without one from the task as long as nobody changed it later.
 */
const DONE = `with moves as (
    select e.task_id, e.at, e.rowid as n, row_number() over (
        partition by e.task_id order by e.at desc, e.rowid desc) as newest
      from task_events e
     where e.at >= ? and e.undone_at is null and (e.code = '::external:closed' or exists (
       select 1 from workflow_states s where s.category = 'done' and e.code = '::status:' || s.id)))
  select m.task_id as taskId, m.at, coalesce(
      (select substr(a.code, 12) from task_events a
        where a.task_id = m.task_id and a.code glob '::assigned:*'
          and (a.at < m.at or (a.at = m.at and a.rowid < m.n))
        order by a.at desc, a.rowid desc limit 1),
      (select coalesce(v.payload->>'$.agentId', '') from events v
        where v.entity_kind = 'task' and v.entity_id = m.task_id and v.name = 'task.assigned'
          and v.at <= m.at order by v.seq limit 1),
      (select t.assignee_agent_id from tasks t where t.id = m.task_id and not exists (
        select 1 from task_events a where a.task_id = t.id and a.code glob '::assigned:*'))
    ) as agentId
    from moves m where m.newest = 1`;

/** When each task that the agent finished since then was finished. Each task stands once. */
export const doneBy = ({ conn }: Pick<Db, 'conn'>, agentId: string, since: number): number[] =>
  (conn.prepare(DONE).all(since) as Row[])
    .filter((row) => row.agentId === agentId)
    .map((row) => row.at);
