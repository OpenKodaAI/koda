import { RunLiveFactsSchema, type RunLiveFacts } from '@koda/contracts/entities/session';
import { toIso } from '../../kernel';
import type { EngineCtx } from './context';
import type { RunRegistry, SessionEventsRead } from './ports';
import { NON_TERMINAL_SQL, type RunRow } from './rows';

/**
 * Run facts behind L10's mood (L06 §5.14): they change only through `run.state_changed`, `step.*`
 * and `tool.*` (the stored rows those events write) plus the engine's in-memory streaming state.
 * Also `SessionEventsRead.toolFinished` (criterion 49) and the `RunRegistry` of open paths.
 */

const WAITING = new Set(['waiting_approval', 'waiting_input']);

interface OpenStep {
  kind: 'model' | 'tool';
  tool_name: string | null;
}

export function liveFactsOf(ctx: EngineCtx, row: RunRow): RunLiveFacts {
  const open = ctx.db.conn
    .prepare(
      `select s.kind, (select json_extract(e.payload, '$.toolName') from session_events e
                        where e.step_id = s.id and e.type = 'tool.requested' limit 1) as tool_name
         from steps s where s.run_id = ? and s.status = 'running' order by s.ord desc limit 1`,
    )
    .get(row.id) as OpenStep | undefined;
  const unknown =
    ctx.db.conn
      .prepare("select 1 from steps where run_id = ? and status = 'unknown' limit 1")
      .get(row.id) !== undefined;
  const streaming = ctx.hub.streamingRuns().has(row.id);
  return RunLiveFactsSchema.parse({
    runId: row.id,
    conversationId: row.conversation_id,
    state: row.status,
    openStep: open?.kind ?? (streaming && row.status === 'running' ? 'model' : null),
    streamingText: streaming,
    hasUnknownStep: unknown,
    // The string is "Waiting for you: {{title}}": the conversation the run waits in.
    request: WAITING.has(row.status)
      ? {
          key: 'agent.activity.waiting',
          params: {
            title:
              (ctx.db.conn
                .prepare('select title from conversations where id = ?')
                .pluck()
                .get(row.conversation_id) as string | null | undefined) ?? '',
          },
        }
      : null,
    activity:
      open?.kind === 'tool' && open.tool_name
        ? { key: 'agent.activity.tool', params: { tool: open.tool_name } }
        : null,
    endedAt: row.ended_at === null ? null : toIso(row.ended_at),
  });
}

/** Non-terminal runs of the agent, plus its latest ended run (L10's `error`/`success`). */
export function liveFactsForAgent(ctx: EngineCtx, agentId: string): RunLiveFacts[] {
  return liveFactsForAgents(ctx, [agentId]).get(agentId) ?? [];
}

const RUNS_PER_AGENT = 200;

export function liveFactsForAgents(ctx: EngineCtx, agentIds: readonly string[]) {
  const wanted = JSON.stringify(agentIds);
  const rows = ctx.db.conn
    .prepare(
      `select r.* from json_each(?) a join runs r on r.agent_id = a.value
        where r.status in ${NON_TERMINAL_SQL}
       union all
       select r.* from json_each(?) a join runs r on r.id = (
         select id from runs where agent_id = a.value and status in ('completed', 'failed')
          order by ended_at desc limit 1)
       order by queued_at`,
    )
    .all(wanted, wanted) as RunRow[];
  const facts = new Map<string, RunLiveFacts[]>();
  for (const row of rows) {
    const list = facts.get(row.agent_id) ?? [];
    facts.set(row.agent_id, list);
    if (list.length < RUNS_PER_AGENT) list.push(liveFactsOf(ctx, row));
  }
  return facts;
}

export function createToolFinishedRead(ctx: EngineCtx): SessionEventsRead {
  return {
    toolFinished(runId) {
      const rows = ctx.db.conn
        .prepare(
          `select f.step_id, f.at,
                  json_extract(r.payload, '$.toolName') as tool_name,
                  json_extract(r.payload, '$.classes') as classes
             from session_events f
             join session_events r
               on r.run_id = f.run_id and r.step_id = f.step_id and r.type = 'tool.requested'
            where f.run_id = ? and f.type = 'tool.finished'
            order by f.seq`,
        )
        .all(runId) as {
        step_id: string;
        at: number;
        tool_name: string | null;
        classes: string | null;
      }[];
      return rows.map((row) => {
        const classes: unknown = row.classes === null ? [] : JSON.parse(row.classes);
        return {
          stepId: row.step_id,
          toolName: row.tool_name ?? '',
          classes: Array.isArray(classes) ? classes.filter((c) => typeof c === 'string') : [],
          at: row.at,
        };
      });
    },
  };
}

/** In-memory paths held open by running tools (L06 §3.1); released when the run ends. */
export function createRunRegistry(
  ctx: EngineCtx,
): RunRegistry & { releaseRun(runId: string): void } {
  const held = new Map<string, Set<string>>();
  return {
    hold(runId, path) {
      const set = held.get(runId) ?? new Set<string>();
      set.add(path);
      held.set(runId, set);
    },
    release(runId, path) {
      held.get(runId)?.delete(path);
    },
    releaseRun(runId) {
      held.delete(runId);
    },
    pathsHeldOpen(agentId) {
      const out = new Set<string>();
      for (const [runId, paths] of held) {
        const row = ctx.db.conn
          .prepare(
            `select 1 from runs where id = ? and agent_id = ? and status in ${NON_TERMINAL_SQL}`,
          )
          .get(runId, agentId);
        if (row) for (const path of paths) out.add(path);
      }
      return [...out];
    },
  };
}
