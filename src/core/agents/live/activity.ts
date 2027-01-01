import { parseEventPayload, type EventPayload } from '@koda/contracts/events';
import type { Db, EventCursors } from '../../db';
import type { Clock, EventBus, KernelEvents, Logger } from '../../kernel';
import type { ConversationTitles, FinishedTools, MovedTasks } from './ports';

/**
 * The durable `activity` consumer (L10 §5.6.4, L18 §2.5): turns persisted run events into
 * `agent_activity` rows. It reads the `events` table from its own cursor (`event_cursors`), so events
 * written while it was stopped appear once after a restart; a row's id is the source event's (or
 * `<evt>:<step>` for tool rows) and is inserted `OR IGNORE`, so a replay writes nothing twice.
 *
 * M3 covers the run events (`run.completed` with an assistant message, `run.failed`, and the
 * send/publish/spend/delete tool calls of ended runs). M4 adds memory and agent-authored skills,
 * M7 the routines an agent wrote and their finished runs, and the moves of the tasks it has.
 */

export const ACTIVITY_CONSUMER = 'activity';
/** Retention (L10 §2): the newest 500 rows per agent and 90 days. */
export const ACTIVITY_KEEP_ROWS = 500;
export const ACTIVITY_KEEP_MS = 90 * 86_400_000;

const NAMES = [
  'run.completed',
  'run.failed',
  'run.cancelled',
  'memory.written',
  'skill.created',
  'skill.revised',
  'automation.created',
  'automation.updated',
  'automation.run_finished',
  'task.status_changed',
] as const;
const NOTABLE = new Set(['send', 'publish', 'spend', 'delete']);
const PAGE = 500;

export interface ActivityDeps {
  db: Db;
  cursors: EventCursors;
  clock: Clock;
  bus: EventBus<KernelEvents>;
  logger: Logger;
  titles: ConversationTitles;
  tools: FinishedTools;
  tasks: MovedTasks;
}

export interface ActivityConsumer {
  /** Processes every event past the cursor; returns the rows it inserted. */
  run(): number;
  stop(): void;
}

interface EventRow {
  seq: number;
  id: string;
  name: (typeof NAMES)[number];
  at: number;
  payload: string;
}

interface RunRow {
  agent_id: string;
  conversation_id: string;
}

export function createActivityConsumer(deps: ActivityDeps): ActivityConsumer {
  const { conn } = deps.db;
  const head = conn.prepare('select max(seq) from events').pluck();
  const page = conn.prepare(
    `select seq, id, name, at, payload from events
      where seq > ? and seq <= ? and name in (${NAMES.map(() => '?').join(', ')})
      order by seq limit ?`,
  );
  const runOf = conn.prepare('select agent_id, conversation_id from runs where id = ?');
  const routineOf = conn.prepare<[string], { agent_id: string | null; name: string }>(
    "select agent_id, name from automations where id = ? and owner_kind = 'agent'",
  );
  const agentExists = conn.prepare('select 1 from agents where id = ?').pluck();
  const replied = conn
    .prepare("select 1 from messages where run_id = ? and author_kind = 'agent' limit 1")
    .pluck();
  const insert = conn.prepare(
    `insert or ignore into agent_activity (id, agent_id, at, kind, key, params, ref_type, ref_id)
     values (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const prune = conn.prepare(
    `delete from agent_activity where agent_id = @agent and (at < @floor or id not in (
       select id from agent_activity where agent_id = @agent order by at desc, id desc limit @keep))`,
  );

  /** A routine that is gone by now has no name to show, and its row would lead nowhere. */
  function routine(
    event: EventRow,
    payload: EventPayload<'automation.created' | 'automation.run_finished'>,
    touched: Set<string>,
  ) {
    if ('author' in payload && payload.author !== 'agent') return 0;
    const row = routineOf.get(payload.automationId);
    if (!row?.agent_id || !agentExists.get(row.agent_id)) return 0;
    touched.add(row.agent_id);
    const ran = 'status' in payload;
    return insert.run(
      event.id,
      row.agent_id,
      event.at,
      'routine',
      ran ? 'agent.feed.routine_ran' : 'agent.feed.routine_written',
      JSON.stringify({ routine: row.name, ...(ran ? { outcome: payload.status } : {}) }),
      'routine',
      payload.automationId,
    ).changes;
  }

  /**
   * The row belongs to who has the task, whoever moved it. A state that nobody renamed has no words
   * here: the client has its name in both languages.
   */
  function moved(
    event: EventRow,
    { taskId, toStateId }: EventPayload<'task.status_changed'>,
    touched: Set<string>,
  ) {
    const task = deps.tasks.find(taskId, toStateId);
    if (!task?.agentId || !agentExists.get(task.agentId)) return 0;
    touched.add(task.agentId);
    return insert.run(
      event.id,
      task.agentId,
      event.at,
      'task',
      'agent.feed.task_moved',
      JSON.stringify({ key: task.key, status: task.stateName ?? '', state: toStateId }),
      'task',
      taskId,
    ).changes;
  }

  function content(event: EventRow, payload: EventPayload<EventRow['name']>, touched: Set<string>) {
    if (!('agentId' in payload) || !payload.agentId || !agentExists.get(payload.agentId)) return 0;
    const { agentId } = payload;
    if ('memoryId' in payload && payload.status === 'active' && payload.scope === 'agent') {
      touched.add(agentId);
      return insert.run(
        event.id,
        agentId,
        event.at,
        'memory',
        'agent.feed.remembered',
        '{}',
        'memory',
        payload.memoryId,
      ).changes;
    }
    if ('skillId' in payload && payload.author === 'agent') {
      touched.add(agentId);
      const tool = event.name === 'skill.created' ? 'create_skill' : 'revise_skill';
      return insert.run(
        event.id,
        agentId,
        event.at,
        'tool',
        'agent.feed.tool',
        JSON.stringify({ tool }),
        'skill',
        payload.skillId,
      ).changes;
    }
    return 0;
  }

  function rows(event: EventRow, touched: Set<string>): number {
    const parsed = parseEventPayload(event.name, JSON.parse(event.payload) as unknown);
    if (!parsed.success) return 0;
    if ('toStateId' in parsed.data) return moved(event, parsed.data, touched);
    if ('automationId' in parsed.data) return routine(event, parsed.data, touched);
    if (!('runId' in parsed.data)) return content(event, parsed.data, touched);
    const payload = parsed.data;
    const run = runOf.get(payload.runId) as RunRow | undefined;
    if (!run || agentExists.get(run.agent_id) === undefined) return 0;
    const conversation = deps.titles.title(run.conversation_id);
    let inserted = 0;
    const add = (id: string, at: number, kind: string, key: string, params: object, ref = true) => {
      const result = insert.run(
        id,
        run.agent_id,
        at,
        kind,
        key,
        JSON.stringify(params),
        ref ? 'conversation' : null,
        ref ? run.conversation_id : null,
      );
      inserted += result.changes;
      touched.add(run.agent_id);
    };
    if (event.name === 'run.completed' && replied.get(payload.runId) !== undefined) {
      add(event.id, event.at, 'message', 'agent.feed.replied', { conversation });
    }
    if (event.name === 'run.failed') {
      add(event.id, event.at, 'error', 'agent.feed.run_failed', {
        conversation,
        code: 'error' in payload ? (payload.error ?? 'run.failed') : 'run.failed',
      });
    }
    for (const call of deps.tools.toolFinished(payload.runId)) {
      if (!call.classes.some((c) => NOTABLE.has(c))) continue;
      add(`${event.id}:${call.stepId}`, call.at, 'tool', 'agent.feed.tool', {
        tool: call.toolName,
      });
    }
    return inserted;
  }

  function run(): number {
    let cursor = deps.cursors.get(ACTIVITY_CONSUMER) ?? 0;
    const end = (head.get() as number | null) ?? 0;
    let total = 0;
    while (cursor < end) {
      const batch = page.all(cursor, end, ...NAMES, PAGE) as EventRow[];
      const next = batch.length < PAGE ? end : (batch.at(-1)?.seq ?? end);
      deps.db.write((tx) => {
        const touched = new Set<string>();
        for (const event of batch) {
          try {
            total += rows(event, touched);
          } catch (error) {
            deps.logger.warn('activity row skipped', { error, event: event.id });
          }
        }
        const floor = deps.clock.now() - ACTIVITY_KEEP_MS;
        for (const agentId of touched)
          prune.run({ agent: agentId, floor, keep: ACTIVITY_KEEP_ROWS });
        deps.cursors.set(tx, ACTIVITY_CONSUMER, next);
      });
      cursor = next;
    }
    return total;
  }

  // A stored event and its feed row commit together, so the feed's append is the wake-up.
  const off = deps.bus.on('feed.appended', () => {
    try {
      run();
    } catch (error) {
      deps.logger.warn('activity consumer failed', { error });
    }
  });
  return { run, stop: off };
}
