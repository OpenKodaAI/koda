import { afterEach, beforeEach, expect, it } from 'vitest';
import { createEventStore, createEventCursors, type Db } from '../../db';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { createInbox, createNeedsYou, type InboxService, type NeedsYouService } from '../../inbox';
import { inboxSourcesOf } from './needs-you';
import { sealLiveWork } from '../../storage';

const tid = (prefix: string, n: number): string => `${prefix}_${String(n).padStart(26, '0')}`;
const AGENT = tid('agt', 1);
const CONVERSATION = tid('cnv', 1);
const SESSION = tid('ses', 1);
const DIGEST = 'a'.repeat(64);
let queueOrd = 0;

function seedBase(db: Db): void {
  db.write((tx) => {
    tx.conn
      .prepare(
        `insert into agents (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue, output_dir, sort_key, created_at, updated_at)
         values (?, 'Ada', 'ada', 'Writer', 's', 'bean', 'fog', '/out', 1, 0, 0)`,
      )
      .run(AGENT);
    tx.conn
      .prepare(
        `insert into conversations (id, kind, title, lead_agent_id, created_at, updated_at)
         values (?, 'dm', 'Ada', ?, 0, 0)`,
      )
      .run(CONVERSATION, AGENT);
    tx.conn
      .prepare(
        `insert into sessions (id, conversation_id, opened_reason, seed, created_at)
         values (?, ?, 'new', 'empty', 0)`,
      )
      .run(SESSION, CONVERSATION);
  });
}

function seedRun(db: Db, runId: string, stepIds: readonly string[] = []): void {
  db.write((tx) => {
    queueOrd += 1;
    tx.conn
      .prepare(
        `insert into runs (id, session_id, conversation_id, agent_id, trigger, initiating_principal,
           queue_ord, runtime, model_id, provider_connection_id, effort, permission_mode,
           root_run_id, queued_at, updated_at)
         values (?, ?, ?, ?, 'user', 'local-desktop', ?, 'native', 'prv_1:m',
           'prv_1', 'medium', 'ask', ?, 0, 0)`,
      )
      .run(runId, SESSION, CONVERSATION, AGENT, queueOrd, runId);
    stepIds.forEach((stepId, i) => {
      tx.conn
        .prepare(
          `insert into steps (id, run_id, session_id, ord, kind, status, created_at)
           values (?, ?, ?, ?, 'tool', 'awaiting_approval', 0)`,
        )
        .run(stepId, runId, SESSION, i);
      tx.conn
        .prepare(
          `insert into tool_calls (step_id, run_id, session_id, agent_id, tool_name, args_json,
             args_digest, classes, status, view_kind, requested_at)
           values (?, ?, ?, ?, 'send_email', '{}', ?, '["send"]', 'awaiting_approval', 'generic', 0)`,
        )
        .run(stepId, runId, SESSION, AGENT, DIGEST);
    });
  });
}

/**
 * How long an inbox item lives (L25 §4.1, §5.5), over the real `runs`, `approvals` and `messages`:
 * it follows the newest occurrence and ends with what it is about.
 */
let t: MigratedTestDb;
let inbox: InboxService;
let ny: NeedsYouService;
let record: (name: string, payload: Record<string, unknown>) => void;
let make: () => NeedsYouService;

const RUN = tid('run', 1);
const RUN2 = tid('run', 2);
const STEP = tid('stp', 1);
const APR = tid('apr', 1);
const APR2 = tid('apr', 2);

beforeEach(() => {
  t = migratedTestDb();
  seedBase(t.db);
  const events = createEventStore({ db: t.db, clock: t.clock, ids: t.ids });
  record = (name, payload) =>
    t.db.write((tx) => {
      events.append(tx, { name, principal: 'system', payload: payload as never });
      t.feed.append(tx, [{ topic: 'conversations', entityId: CONVERSATION, op: 'upsert' }]);
    });
  inbox = createInbox({ ...t, bus: { emit: () => {} } });
  inbox.attachNeedsYou();
  make = () =>
    createNeedsYou({
      db: t.db,
      feed: t.feed,
      cursors: createEventCursors({ db: t.db, clock: t.clock }),
      clock: t.clock,
      inbox,
      sources: inboxSourcesOf(t.db),
      bus: { emit: () => {} },
      warn: () => {},
      onFeedAppended: (handler) => t.bus.on('feed.appended', () => handler()),
    });
  ny = make();
  ny.start();
});
afterEach(() => {
  ny.stop();
  inbox.stop();
  t.close();
});

const set = (sql: string, ...args: (string | number | null)[]) =>
  t.db.write((tx) => tx.conn.prepare(sql).run(...args));

const runPayload = (runId: string, extra: Record<string, unknown> = {}) => ({
  runId,
  sessionId: SESSION,
  trigger: 'user',
  ...extra,
});

function insertApproval(id: string, runId: string, state = 'pending'): void {
  set(
    `insert into approvals (id, kind, blocking, run_id, conversation_id, agent_id, tool_name,
       reason_codes, details, options, requested_at, expires_at, state)
     values (?, 'tool', 1, ?, ?, ?, 'send_email', '[]', '[]', '[]', ?, ?, ?)`,
    id,
    runId,
    CONVERSATION,
    AGENT,
    t.clock.now(),
    t.clock.now() + 3_600_000,
    state,
  );
}

const failed = () => inbox.list({ filter: 'failed', showRead: false }).items;
const actionsOf = (id: string | undefined) =>
  inbox
    .list({ filter: 'all', showRead: true })
    .items.find((item) => item.id === id)
    ?.actions?.map((action) => action.id);

let ord = 0;
/** A message of the conversation: what the user wrote, or the answer of a run. */
function say(
  id: string,
  author: 'user' | 'agent',
  runId: string | null,
  status = 'complete',
): void {
  ord += 1;
  set(
    `insert into messages (id, conversation_id, session_id, run_id, ord, author_kind, author_agent_id,
       status, blocks, first_seq, last_seq, created_at, updated_at)
     values (?, ?, ?, ?, ?, ?, ?, ?, '[]', 0, 0, 0, 0)`,
    id,
    CONVERSATION,
    SESSION,
    runId,
    ord,
    author,
    author === 'agent' ? AGENT : null,
    status,
  );
}

function fail(runId: string, n: number): void {
  seedRun(t.db, runId);
  say(tid('msg', n * 10), 'user', null);
  say(tid('msg', n * 10 + 1), 'agent', runId, 'failed');
  set(
    "update runs set status = 'failed', input_message_id = ? where id = ?",
    tid('msg', n * 10),
    runId,
  );
  record('run.failed', runPayload(runId, { error: 'provider.unavailable' }));
  t.clock.advance(60_000);
}

it('L25 AC 22: Retry repeats the last failure of the conversation, and only while it is the last answer', () => {
  fail(RUN, 1);
  fail(RUN2, 2);
  const [item] = failed();
  expect(failed()).toHaveLength(1);
  expect(item).toMatchObject({
    count: 2,
    variant: 'run-failed',
    runId: RUN2,
    messageId: tid('msg', 20),
  });
  expect(actionsOf(item?.id)).toEqual(['retry', 'open']);
  // The conversation goes on: a retry of the item would now take those turns away.
  const next = tid('run', 3);
  seedRun(t.db, next);
  say(tid('msg', 30), 'user', null);
  say(tid('msg', 31), 'agent', next);
  expect(actionsOf(item?.id)).toEqual(['open']);
});

it('R4748: Retry is over once the conversation has a new session', () => {
  fail(RUN, 1);
  const [item] = failed();
  expect(actionsOf(item?.id)).toEqual(['retry', 'open']);
  set("update sessions set status = 'closed', closed_at = 1 where id = ?", SESSION);
  expect(actionsOf(item?.id)).toEqual(['open']);
});

it('an expired approval is over once Retry asked the question again (L25 §4.1)', () => {
  seedRun(t.db, RUN, [STEP]);
  insertApproval(APR, RUN);
  set("update runs set status = 'waiting_approval' where id = ?", RUN);
  record('approval.requested', { approvalId: APR, kind: 'tool', runId: RUN, answerableBy: 'any' });
  set("update approvals set state = 'expired' where id = ?", APR);
  set("update runs set status = 'held', hold_reason = 'approval-expired' where id = ?", RUN);
  record('approval.expired', { approvalId: APR, kind: 'tool', runId: RUN });
  record('run.held', runPayload(RUN, { reason: 'approval-expired' }));
  const [expired] = failed();
  expect(expired).toMatchObject({ variant: 'approval-expired', read: false });
  expect(actionsOf(expired?.id)).toEqual(['retry', 'continue-without', 'stop']);
  // `approvals.retry` (L06 §4.1): the run waits again, on a new approval.
  t.clock.advance(1_000);
  insertApproval(APR2, RUN);
  set("update runs set status = 'waiting_approval', hold_reason = null where id = ?", RUN);
  record('approval.requested', { approvalId: APR2, kind: 'tool', runId: RUN, answerableBy: 'any' });
  record('run.waiting', runPayload(RUN, { wait: 'approval', waitSeq: 2 }));
  expect(ny.list({}).items).toMatchObject([{ key: `run:${RUN}`, reason: 'approval' }]);
  expect(failed()).toEqual([]);
  expect(actionsOf(expired?.id)).toEqual(['open']);
  expect(inbox.counts()).toMatchObject({ all: 1, needsYou: 1 });
});

it('a hold or an interruption that was over before it was read makes no item', () => {
  seedRun(t.db, RUN);
  seedRun(t.db, RUN2);
  ny.stop();
  set("update runs set status = 'held', hold_reason = 'credentials' where id = ?", RUN);
  record('run.held', runPayload(RUN, { reason: 'credentials' }));
  set("update runs set status = 'running', hold_reason = null where id = ?", RUN);
  record('run.started', runPayload(RUN));
  set("update runs set status = 'interrupted' where id = ?", RUN2);
  record('run.interrupted', runPayload(RUN2, { autoResume: false }));
  set("update runs set status = 'running' where id = ?", RUN2);
  record('run.resumed', runPayload(RUN2));
  ny = make();
  ny.start();
  expect(ny.list({}).items).toEqual([]);
  expect(failed()).toEqual([]);
});

it('a restore or an import leaves no question about the work that it cancelled', () => {
  seedRun(t.db, RUN, [STEP]);
  insertApproval(APR, RUN);
  set("update runs set status = 'waiting_approval' where id = ?", RUN);
  record('approval.requested', { approvalId: APR, kind: 'tool', runId: RUN, answerableBy: 'any' });
  const [item] = inbox.list({ filter: 'needs-you', showRead: false }).items;
  expect(item).toMatchObject({ kind: 'decision', read: false });
  ny.stop();
  const has = (table: string) =>
    t.db.conn
      .prepare("select 1 from sqlite_master where type = 'table' and name = ?")
      .get(table) !== undefined;
  t.db.write((tx) => sealLiveWork(tx.conn, has, t.clock.now()));
  ny = make();
  ny.start();
  expect(ny.count().count).toBe(0);
  expect(inbox.counts().all).toBe(0);
  expect(actionsOf(item?.id)).toEqual(['open']);
});

it('items whose page is gone are over (L25 §5.6)', () => {
  fail(RUN, 1);
  inbox.add({
    kind: 'notice',
    titleKey: 'inbox.routine_written',
    href: `/agents/${AGENT}`,
    coalesceKey: 'routine-written:x',
    eventSeq: 1,
  });
  record('conversation.deleted', { conversationId: CONVERSATION, kind: 'dm' });
  expect(failed()).toEqual([]);
  expect(inbox.counts().all).toBe(1);
  record('agent.deleted', { agentId: AGENT });
  expect(inbox.counts().all).toBe(0);
});
