import type { EventName, EventPayload } from '@koda/contracts/events';
import type { Principal } from '@koda/contracts/principal';
import {
  createEventCursors,
  createEventStore,
  createWorkEvents,
  publishEvent,
  type ChangeFeed,
  type Db,
} from '../../db';
import {
  createDomainBus,
  type Clock,
  type EventBus,
  type IdGenerator,
  type KernelEvents,
} from '../../kernel';
import { createTaskBoard, type RunFacts, type TaskBoardDeps } from './index';

/** The board over a migrated test database, with agents and runs a test can change. */

export interface BoardParts {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  ids: IdGenerator;
  bus: EventBus<KernelEvents>;
}

export const USER = { principal: 'local-desktop', clientId: 'test' } as const;

type Agent = { id: string; name: string; archived: boolean };

export function boardFixture(t: BoardParts, overrides: Partial<TaskBoardDeps> = {}) {
  const agents: Agent[] = [];
  const runs = new Map<string, RunFacts>();
  const created = new Map<string, number>();
  let lead: string | null = null;
  const domainBus = createDomainBus();
  const deps: TaskBoardDeps = {
    db: t.db,
    feed: t.feed,
    clock: t.clock,
    ids: t.ids,
    events: createEventStore(t),
    domainBus,
    agents: {
      get: (id) => agents.find((agent) => agent.id === id),
      all: () => agents,
      leadId: () => lead,
    },
    runs: {
      facts: (id) => runs.get(id),
      tasksCreated: (id) => created.get(id) ?? 0,
    },
    repoExists: (id) => t.db.conn.prepare('select 1 from repos where id = ?').get(id) !== undefined,
    maxChainDepth: () => 2,
    ...overrides,
  };
  const board = createTaskBoard(deps);
  const { tasks, workflow } = board.services;
  if (!tasks || !workflow) throw new Error('no services');
  const events = createWorkEvents({
    db: t.db,
    clock: t.clock,
    cursors: createEventCursors(t),
    onFeedAppended: (handler) => t.bus.on('feed.appended', () => handler()),
    warn: (message, fields) => {
      throw new Error(`${message} ${JSON.stringify(fields)}`);
    },
  });
  board.follow(events);
  const { conn } = t.db;

  return {
    board,
    agents,
    publisher: { events: deps.events, domainBus },
    tasks: tasks as Required<typeof tasks>,
    workflow: workflow as Required<typeof workflow>,
    events,
    created,
    setLead: (id: string | null) => void (lead = id),
    agent(name: string, archived = false): `agt_${string}` {
      const id = t.ids.next('agt');
      t.db.write((tx) =>
        tx.conn
          .prepare(
            `insert into agents (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue,
               output_dir, sort_key, created_at, updated_at)
             values (?, ?, ?, 'Writer', 's', 'bean', 'fog', '/out', 1, 0, 0)`,
          )
          .run(id, name, name.toLowerCase()),
      );
      agents.push({ id, name, archived });
      return id;
    },
    run(facts: Partial<RunFacts> & { agentId: string }): RunFacts {
      const runId = facts.runId ?? t.ids.next('run');
      const run: RunFacts = {
        runId,
        rootRunId: runId,
        chainDepth: 0,
        mode: 'ask',
        tainted: false,
        routesTaskId: null,
        ...facts,
      };
      runs.set(runId, run);
      return run;
    },
    /** Stores a source event as its producer does. */
    emit<N extends EventName>(name: N, payload: EventPayload<N>, principal: Principal = 'system') {
      t.db.write((tx) => {
        publishEvent(deps, tx, name, principal, payload);
        t.feed.append(tx, [{ topic: 'status', entityId: null, op: 'invalidate' }]);
      });
    },
    /** The stored events of the board, oldest first. */
    stored: (prefix = 'task.') =>
      (
        conn
          .prepare(
            `select name, principal, payload from events where name like ? || '%' order by seq`,
          )
          .all(prefix) as { name: string; principal: string; payload: string }[]
      ).map((row) => ({ ...row, payload: JSON.parse(row.payload) as Record<string, unknown> })),
    history: (taskId: string) =>
      conn
        .prepare('select * from task_events where task_id = ? order by at, id')
        .all(taskId) as Record<string, unknown>[],
    row: (taskId: string) =>
      conn.prepare('select * from tasks where id = ?').get(taskId) as Record<string, unknown>,
  };
}

export type BoardFixture = ReturnType<typeof boardFixture>;
