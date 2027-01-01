import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { activityPage } from '../queries';
import { createEventStore, createEventCursors } from '../../db';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import {
  ACTIVITY_CONSUMER,
  ACTIVITY_KEEP_MS,
  ACTIVITY_KEEP_ROWS,
  createActivityConsumer,
  type ActivityConsumer,
} from './activity';
import { AGENT, CONVERSATION, SESSION, fakeTools, seedBase, seedRun, tid } from './testing';

/** The durable `activity` consumer (L10 §5.6.4, AC 27). */

let t: MigratedTestDb;
let tools: ReturnType<typeof fakeTools>;
let consumer: ConsumerHandle | undefined;
const TASK = tid('tsk', 1);
let task: { key: string; agentId: string | null; stateName: string | null };
type ConsumerHandle = ActivityConsumer;

const build = (): ConsumerHandle => {
  consumer = createActivityConsumer({
    db: t.db,
    cursors: createEventCursors({ db: t.db, clock: t.clock }),
    clock: t.clock,
    bus: t.bus,
    logger: t.logger,
    titles: { title: () => 'Plan' },
    tools,
    tasks: { find: (id) => (id === TASK ? task : undefined) },
  });
  return consumer;
};

/** A stored `run.<outcome>` event with its feed row, in one transaction, as S writes it. */
function runEvent(
  name: 'run.completed' | 'run.failed' | 'run.cancelled',
  runId: string,
  extra = {},
) {
  t.db.write((tx) => {
    createEventStore({ db: t.db, clock: t.clock, ids: t.ids }).append(tx, {
      name,
      principal: 'system',
      payload: { runId, sessionId: SESSION, trigger: 'user', ...extra },
      entityKind: 'run',
      entityId: runId,
    });
    t.feed.append(tx, [{ topic: 'agents', entityId: AGENT, op: 'upsert' }]);
  });
}

function reply(runId: string): void {
  t.db.write((tx) => {
    tx.conn
      .prepare(
        `insert into messages (id, conversation_id, session_id, ord, run_id, author_kind,
           author_agent_id, status, blocks, first_seq, last_seq, created_at, updated_at)
         values (?, ?, ?, 0, ?, 'agent', ?, 'complete', '[]', 1, 1, 0, 0)`,
      )
      .run(tid('msg', 1), CONVERSATION, SESSION, runId, AGENT);
  });
}

const rows = () =>
  t.db.conn
    .prepare('select id, kind, key, params, ref_type, ref_id from agent_activity order by at, id')
    .all() as {
    id: string;
    kind: string;
    key: string;
    params: string;
    ref_type: string | null;
    ref_id: string | null;
  }[];

beforeEach(() => {
  t = migratedTestDb();
  seedBase(t.db);
  task = { key: 'KODA-7', agentId: AGENT, stateName: null };
  tools = fakeTools();
});
afterEach(() => {
  consumer?.stop();
  consumer = undefined;
  t.close();
});

describe('activity consumer', () => {
  it('writes a feed row per persisted run event as it happens', () => {
    build();
    const run = tid('run', 1);
    seedRun(t.db, run, { status: 'completed' });
    reply(run);
    runEvent('run.completed', run);
    const failed = tid('run', 2);
    seedRun(t.db, failed, { status: 'failed' });
    runEvent('run.failed', failed, { error: 'provider.rate_limited' });
    expect(rows().map((r) => [r.kind, r.key])).toEqual([
      ['message', 'agent.feed.replied'],
      ['error', 'agent.feed.run_failed'],
    ]);
    expect(JSON.parse(rows()[1]?.params ?? '{}')).toEqual({
      conversation: 'Plan',
      code: 'provider.rate_limited',
    });
    expect(rows()[0]).toMatchObject({ ref_type: 'conversation', ref_id: CONVERSATION });
  });

  it('a completed run without an assistant message writes no row', () => {
    build();
    const run = tid('run', 1);
    seedRun(t.db, run, { status: 'completed' });
    runEvent('run.completed', run);
    expect(rows()).toEqual([]);
  });

  it('tool rows: only send, publish, spend and delete calls, one row per step', () => {
    build();
    const run = tid('run', 1);
    seedRun(t.db, run, { status: 'cancelled' });
    tools.set(run, [
      { stepId: tid('stp', 1), toolName: 'send_email', classes: ['send'], at: t.clock.now() },
      { stepId: tid('stp', 2), toolName: 'read_file', classes: ['read'], at: t.clock.now() },
      {
        stepId: tid('stp', 3),
        toolName: 'delete_file',
        classes: ['write', 'delete'],
        at: t.clock.now(),
      },
    ]);
    runEvent('run.cancelled', run);
    expect(rows().map((r) => [r.kind, JSON.parse(r.params)])).toEqual([
      ['tool', { tool: 'send_email' }],
      ['tool', { tool: 'delete_file' }],
    ]);
    expect(rows()[0]?.id).toMatch(/^evt_.*:stp_/);
  });

  it('L10 AC 27: events persisted while the consumer was stopped appear once after a restart', () => {
    const first = build();
    const a = tid('run', 1);
    seedRun(t.db, a, { status: 'failed' });
    runEvent('run.failed', a);
    expect(rows()).toHaveLength(1);
    first.stop();
    const b = tid('run', 2);
    const c = tid('run', 3);
    seedRun(t.db, b, { status: 'failed' });
    seedRun(t.db, c, { status: 'failed' });
    runEvent('run.failed', b);
    runEvent('run.failed', c);
    expect(rows()).toHaveLength(1);
    const second = build();
    expect(second.run()).toBe(2);
    expect(rows()).toHaveLength(3);
    // A restart again and a manual replay write nothing twice.
    expect(second.run()).toBe(0);
    second.stop();
    expect(build().run()).toBe(0);
    expect(rows()).toHaveLength(3);
  });

  it('a replay from a rewound cursor inserts nothing twice', () => {
    const c = build();
    const run = tid('run', 1);
    seedRun(t.db, run, { status: 'failed' });
    runEvent('run.failed', run);
    t.db.write((tx) =>
      createEventCursors({ db: t.db, clock: t.clock }).set(tx, ACTIVITY_CONSUMER, 0),
    );
    expect(c.run()).toBe(0);
    expect(rows()).toHaveLength(1);
  });

  it('retention: the newest 500 rows and 90 days per agent', () => {
    const c = build();
    t.db.write((tx) => {
      const insert = tx.conn.prepare(
        `insert into agent_activity (id, agent_id, at, kind, key) values (?, ?, ?, 'error', 'agent.feed.run_failed')`,
      );
      for (let i = 0; i < ACTIVITY_KEEP_ROWS + 20; i++)
        insert.run(`old_${i}`, AGENT, t.clock.now() - 1_000 + i);
      insert.run('ancient', AGENT, t.clock.now() - ACTIVITY_KEEP_MS - 1);
    });
    const run = tid('run', 1);
    seedRun(t.db, run, { status: 'failed' });
    runEvent('run.failed', run);
    c.run();
    const count = t.db.conn.prepare('select count(*) from agent_activity').pluck().get();
    expect(count).toBe(ACTIVITY_KEEP_ROWS);
    expect(rows().some((r) => r.id === 'ancient')).toBe(false);
  });
});

it('keeps agent memory and skill activity once, without copying private titles into retained activity', () => {
  const mem = tid('mem', 1),
    skill = tid('skl', 1);
  const events = createEventStore(t);
  t.db.write((tx) => {
    tx.conn
      .prepare(
        `insert into memories(id,scope,agent_id,kind,title,content,source,content_hash,created_at,updated_at)
   values (?,'agent',?,'fact','Private title','Private content','agent',?,0,0)`,
      )
      .run(mem, AGENT, 'f'.repeat(64));
    events.append(tx, {
      name: 'memory.written',
      principal: 'system',
      payload: { agentId: AGENT, memoryId: mem, scope: 'agent', status: 'active', source: 'agent' },
    });
    events.append(tx, {
      name: 'memory.written',
      principal: 'system',
      payload: {
        agentId: AGENT,
        memoryId: tid('mem', 2),
        scope: 'agent',
        status: 'pending',
        source: 'import',
      },
    });
    for (const [name, author] of [
      ['skill.created', 'agent'],
      ['skill.revised', 'agent'],
      ['skill.revised', 'user'],
    ] as const) {
      events.append(tx, {
        name,
        principal: 'system',
        payload: { author, skillId: skill, version: 1, agentId: AGENT },
      });
    }
  });
  const reader = build();
  expect(reader.run()).toBe(3);
  expect(reader.run()).toBe(0);
  expect(rows().map((r) => [r.kind, r.ref_type, r.ref_id, JSON.parse(r.params)])).toEqual([
    ['memory', 'memory', mem, {}],
    ['tool', 'skill', skill, { tool: 'create_skill' }],
    ['tool', 'skill', skill, { tool: 'revise_skill' }],
  ]);
  const page = () => activityPage(t, AGENT, 4).items;
  expect(page().find((item) => item.kind === 'memory')?.summary.params).toEqual({
    title: 'Private title',
  });
  t.db.write((tx) => tx.conn.prepare('delete from memories where id=?').run(mem));
  expect(page().map((r) => r.kind)).toEqual(['tool', 'tool']);
});

it('L10 §5.6.4: a move of a task is a row of the agent that has it (R5595)', () => {
  build();
  const move = (toStateId: string, taskId = TASK) =>
    t.db.write((tx) => {
      createEventStore({ db: t.db, clock: t.clock, ids: t.ids }).append(tx, {
        name: 'task.status_changed',
        principal: 'system',
        payload: { taskId, fromStateId: 'planned', toStateId, actor: { kind: 'user' } },
        entityKind: 'task',
        entityId: taskId,
      });
      t.feed.append(tx, [{ topic: 'tasks', entityId: taskId, op: 'upsert' }]);
    });
  move('in-progress');
  task = { ...task, stateName: 'QA' };
  move('wfs_01J00000000000000000000001');
  move('done', tid('tsk', 2));
  task = { ...task, agentId: null };
  move('done');
  expect(rows().map((r) => [r.kind, r.ref_type, r.ref_id, JSON.parse(r.params)])).toEqual([
    ['task', 'task', TASK, { key: 'KODA-7', status: '', state: 'in-progress' }],
    [
      'task',
      'task',
      TASK,
      { key: 'KODA-7', status: 'QA', state: 'wfs_01J00000000000000000000001' },
    ],
  ]);
});
