import { ToolClassSchema } from '@koda/contracts/entities/tool';
import * as z from 'zod';
import type { Db } from '../../db';
import type { SessionFact, SessionFacts, StepFact, StepFacts } from '../../usage';

/** What the engine knows about sessions, for the reports (L21 §5.9.6 and §5.9.8). */

const LIVE = "('queued', 'running', 'waiting_approval', 'waiting_input')";

function statusOf(live: number, latest: string | null): SessionFact['status'] {
  if (live) return 'running';
  if (latest === 'failed') return 'failed';
  return latest === null || latest === 'completed' ? 'completed' : 'stopped';
}

export function createSessionFacts(db: Pick<Db, 'conn'>): SessionFacts {
  const rows = db.conn.prepare(
    `select s.id, c.title, c.lead_agent_id as agentId, s.created_at as startedAt,
        (select coalesce(sum(coalesce(r.ended_at, @now) - r.started_at), 0) from runs r
          where r.session_id = s.id and r.started_at is not null) as active,
        exists (select 1 from runs r where r.session_id = s.id and r.status in ${LIVE}) as live,
        (select r.status from runs r where r.session_id = s.id
          order by r.queued_at desc, r.queue_ord desc limit 1) as latest
       from json_each(@ids) wanted join sessions s on s.id = wanted.value
       join conversations c on c.id = s.conversation_id`,
  );
  return {
    sessions(ids, now) {
      const found = rows.all({ ids: JSON.stringify(ids), now }) as {
        id: string;
        title: string;
        agentId: string | null;
        startedAt: number;
        active: number;
        live: number;
        latest: string | null;
      }[];
      return new Map(
        found.map(({ id, title, agentId, startedAt, active, live, latest }) => [
          id,
          {
            title,
            agentId,
            startedAt,
            activeSeconds: Math.floor(Math.max(0, active) / 1_000),
            status: statusOf(live, latest),
          },
        ]),
      );
    },
  };
}

interface StepRow {
  id: string;
  runId: string;
  kind: 'model' | 'tool';
  startedAt: number;
  endedAt: number | null;
  runStatus: string;
  name: string | null;
  classes: string | null;
  args: string | null;
}

const Classes = z.array(ToolClassSchema);
const ShellArgs = z.object({ command: z.string() });

function parsed<T>(schema: z.ZodType<T>, text: string | null): T | undefined {
  try {
    return schema.safeParse(JSON.parse(text ?? 'null')).data;
  } catch {
    return undefined;
  }
}

/** A runtime keeps its own arguments, so only a command that Koda ran is known. */
function toolOf({ name, classes, args }: StepRow): StepFact['tools'][number] | undefined {
  if (name === null) return undefined;
  const [first, second] =
    name === 'shell' ? (parsed(ShellArgs, args)?.command.trim().split(/\s+/) ?? []) : [];
  return {
    name,
    classes: parsed(Classes, classes) ?? [],
    ...(first ? { command: second === undefined ? [first] : [first, second] } : {}),
  };
}

export function createStepFacts(db: Pick<Db, 'conn'>): StepFacts {
  const session = db.conn.prepare('select 1 from sessions where id = ?');
  const rows = db.conn.prepare(
    `select s.id, s.run_id as runId, s.kind, s.created_at as startedAt, s.ended_at as endedAt,
        r.status as runStatus, t.tool_name as name, t.classes, t.args_json as args
       from steps s join runs r on r.id = s.run_id left join tool_calls t on t.step_id = s.id
      where s.session_id = ? order by r.queued_at, r.queue_ord, s.ord`,
  );
  return {
    steps(sessionId) {
      if (!session.get(sessionId)) return null;
      const steps: StepFact[] = [];
      for (const row of rows.iterate(sessionId) as IterableIterator<StepRow>) {
        const { id, runId, kind, startedAt, endedAt } = row;
        const last = steps.at(-1);
        const tool = toolOf(row);
        const failed = row.runStatus === 'failed';
        if (kind === 'tool' && last?.runId === runId) {
          // The calls of one answer of the model belong to that step.
          steps[steps.length - 1] = {
            ...last,
            endedAt:
              endedAt === null || last.endedAt === null ? null : Math.max(last.endedAt, endedAt),
            tools: tool ? [...last.tools, tool] : last.tools,
          };
          continue;
        }
        // Only the last step of a failed run is where it stopped.
        if (last?.runId === runId && last.failed)
          steps[steps.length - 1] = { ...last, failed: false };
        steps.push({ id, runId, kind, startedAt, endedAt, failed, tools: tool ? [tool] : [] });
      }
      return steps;
    },
  };
}
