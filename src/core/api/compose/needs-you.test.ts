import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEventStore, createEventCursors, type Db } from '../../db';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { createInbox, createNeedsYou, type InboxService, type NeedsYouService } from '../../inbox';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import { tempDir } from '../../kernel/testing';
import {
  createInProcessClient,
  fakeHostBridge,
  fakeOsUser,
  openTestCore,
  testKeyWrapper,
} from '../testing';
import { inboxSourcesOf } from './needs-you';

const tid = (prefix: string, n: number): string => `${prefix}_${String(n).padStart(26, '0')}`;
const AGENT = tid('agt', 1);
const CONVERSATION = tid('cnv', 1);
const SESSION = tid('ses', 1);
const DIGEST = 'a'.repeat(64);
let queueOrd = 0;

/** Agent, conversation and session the runs hang on. */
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

/** A `runs` row and one `steps` + `tool_calls` row per step id. */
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
 * The adapters of package A wave 2 over the real `runs`, `approvals` and `tool_calls` tables:
 * what the consumers see of them (L25 §5.13, R106), end to end with the event store.
 */

let t: MigratedTestDb;
let inbox: InboxService;
let ny: NeedsYouService;
let record: (name: string, payload: Record<string, unknown>) => void;

const RUN = tid('run', 1);
const RUN2 = tid('run', 2);
const STEP = tid('stp', 1);
const APR = tid('apr', 1);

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
  ny = createNeedsYou({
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

function insertApproval(id: string, runId: string, kind: string, blocking: number): void {
  set(
    `insert into approvals (id, kind, blocking, run_id, conversation_id, agent_id, tool_name,
       reason_codes, details, options, requested_at, expires_at)
     values (?, ?, ?, ?, ?, ?, 'send_email', '[]', '[]', '[]', ?, ?)`,
    id,
    kind,
    blocking,
    runId,
    CONVERSATION,
    AGENT,
    t.clock.now(),
    t.clock.now() + 3_600_000,
  );
}

describe('inboxSourcesOf over the real tables', () => {
  function requestTool() {
    seedRun(t.db, RUN, [STEP]);
    insertApproval(APR, RUN, 'tool', 1);
    set("update runs set status = 'waiting_approval' where id = ?", RUN);
    record('approval.requested', {
      approvalId: APR,
      kind: 'tool',
      runId: RUN,
      answerableBy: 'any',
    });
  }

  it('a run waiting on a blocking approval is one run: row with the agent name and the card title', () => {
    requestTool();
    expect(ny.list({}).items).toMatchObject([
      {
        key: `run:${RUN}`,
        reason: 'approval',
        approvalId: APR,
        agentId: AGENT,
        conversationId: CONVERSATION,
        title: { key: 'inbox.decision.tool', params: { agent: 'Ada', title: 'send email' } },
      },
    ]);
    expect(inbox.counts().needsYou).toBe(1);
  });

  it.each([
    [
      { tool_name: 'browser_fill_secret', target: 'https://shop.test', subject_ref: null },
      { key: 'inbox.decision.fill', params: { agent: 'Ada', title: 'https://shop.test' } },
    ],
    [
      { tool_name: 'computer', target: null, subject_ref: 'computer:csn_1' },
      { key: 'inbox.decision.screen', params: { agent: 'Ada' } },
    ],
    [
      { tool_name: 'computer', target: null, subject_ref: null },
      { key: 'inbox.decision.tool', params: { agent: 'Ada', title: 'computer' } },
    ],
  ])('R5404: says what is asked for and not the name of the tool: %o', (row, title) => {
    seedRun(t.db, RUN, [STEP]);
    insertApproval(APR, RUN, 'tool', 1);
    set(
      'update approvals set tool_name = ?, target = ?, subject_ref = ? where id = ?',
      row.tool_name,
      row.target,
      row.subject_ref,
      APR,
    );
    set("update runs set status = 'waiting_approval' where id = ?", RUN);
    record('approval.requested', { approvalId: APR, kind: 'tool', answerableBy: 'any' });
    expect(ny.list({}).items).toMatchObject([{ title }]);
    expect(inbox.list({ filter: 'all', limit: 5 }).items).toMatchObject([{ title }]);
  });

  it('L25 AC 13 and 14: a pause and projection rebuild preserve the original unread tool request and expiry', () => {
    requestTool();
    const before = ny.list({}).items;
    const [row] = before;
    if (!row?.inboxItemId || !row.expiresAt) throw new Error('missing pending item');
    const id = row.inboxItemId;
    t.clock.advance(1_000);
    set(
      "update runs set status='paused',resume_to='waiting_approval',updated_at=? where id=?",
      t.clock.now(),
      RUN,
    );
    record('run.paused', runPayload(RUN));
    expect(ny.list({}).items).toEqual(before);
    expect(inbox.list({ filter: 'needs-you', showRead: false }).items).toMatchObject([
      { id, read: false },
    ]);
    const until = new Date(t.clock.now() + 7 * 86_400_000).toISOString();
    expect(inbox.snooze(id, until).value.until).toBe(row.expiresAt);
    set("delete from event_cursors where consumer = 'needs-you'");
    set('delete from needs_you');
    ny.rebuild();
    expect(ny.list({}).items).toEqual(before);
    // Put off: the tab lists nothing, while the run still waits (§5.7).
    expect(inbox.counts()).toMatchObject({ all: 0, needsYou: 0 });
    expect(ny.count().count).toBe(1);
    set("update runs set status='waiting_approval',resume_to=null where id=?", RUN);
    record('run.waiting', runPayload(RUN, { wait: 'approval', waitSeq: 1 }));
    inbox.unsnooze(id);
    expect(inbox.list({ filter: 'needs-you', showRead: false }).items).toMatchObject([
      { id, read: false },
    ]);
    expect(ny.list({}).items).toEqual(before);
  });

  it('a held run and a run with an unknown tool call are rows; a task-limit hold is not', () => {
    seedRun(t.db, RUN, [STEP]);
    seedRun(t.db, RUN2);
    set("update runs set status = 'held', hold_reason = 'task-limit' where id = ?", RUN2);
    record('run.held', runPayload(RUN2, { reason: 'task-limit' }));
    expect(ny.list({}).items).toEqual([]);
    set("update tool_calls set status = 'unknown' where step_id = ?", STEP);
    set("update runs set status = 'paused' where id = ?", RUN);
    record('run.paused', runPayload(RUN));
    expect(ny.list({}).items).toMatchObject([{ key: `run:${RUN}`, reason: 'unknown' }]);
  });

  it('L18 §2.6: a failed run of an automation leaves its item to automation.run_failed', () => {
    seedRun(t.db, RUN);
    seedRun(t.db, RUN2);
    set(
      "update runs set status = 'failed', automation_run_id = ? where id = ?",
      tid('arn', 1),
      RUN,
    );
    set(
      `update runs set status = 'failed', error_code = 'provider.timeout',
         error_params = '{"provider":"OpenAI"}' where id = ?`,
      RUN2,
    );
    const failed = () =>
      t.db.conn.prepare("select run_id from inbox_items where kind = 'failed'").pluck().all();
    record('run.failed', runPayload(RUN, { trigger: 'automation', error: 'provider.unavailable' }));
    expect(failed()).toEqual([]);
    record('run.failed', runPayload(RUN2, { error: 'provider.unavailable' }));
    expect(failed()).toEqual([RUN2]);
    // L25 §5.2: the body is the text of the error, with what it names.
    expect(inbox.list({ filter: 'all', showRead: true }).items).toMatchObject([
      { body: { key: 'provider.timeout', params: { provider: 'OpenAI' } } },
    ]);
    set("delete from event_cursors where consumer = 'needs-you'");
    ny.rebuild();
    expect(failed()).toEqual([RUN2]);
  });

  it('rebuilds the same rows from the tables after the cursor is lost', () => {
    seedRun(t.db, RUN, [STEP]);
    seedRun(t.db, RUN2);
    insertApproval(APR, RUN, 'tool', 1);
    set("update runs set status = 'waiting_approval' where id = ?", RUN);
    set("update runs set status = 'held', hold_reason = 'budget' where id = ?", RUN2);
    const standalone = tid('apr', 2);
    insertApproval(standalone, RUN2, 'memory.write', 0);
    record('approval.requested', {
      approvalId: APR,
      kind: 'tool',
      runId: RUN,
      answerableBy: 'any',
    });
    record('run.held', runPayload(RUN2, { reason: 'budget' }));
    record('approval.requested', {
      approvalId: standalone,
      kind: 'memory.write',
      runId: RUN2,
      answerableBy: 'any',
    });
    const shape = () =>
      ny
        .list({})
        .items.map((row) => [row.key, row.reason, row.inboxItemId])
        .sort();
    const before = shape();
    expect(before).toHaveLength(3);
    set("delete from event_cursors where consumer = 'needs-you'");
    set('delete from needs_you');
    ny.rebuild();
    expect(shape()).toEqual(before);
  });
});

let core: ReturnType<typeof openTestCore> | undefined;
let dirs: ReturnType<typeof tempDir>[] = [];
afterEach(() => {
  core?.close();
  for (const dir of dirs) dir.cleanup();
  core = undefined;
  dirs = [];
});

describe('needs-you in the composed Core', () => {
  it('serves needsYou.list and needsYou.count and follows a held run through the feed', async () => {
    const home = tempDir('koda-ny-home-');
    const data = tempDir('koda-ny-data-');
    dirs = [home, data];
    core = openTestCore({}, data.path, {
      ports: {
        hostBridge: fakeHostBridge({}),
        keyWrapper: testKeyWrapper(),
        osUser: fakeOsUser({ homeDir: home.path }),
      },
    });
    const client = createInProcessClient(core.core);
    await client.vault.setup({ method: 'passphrase', passphrase: 'needs you pass phrase' });
    const hello = await client.system.hello({
      contractVersion: CONTRACT_VERSION,
      client: { kind: 'dev', version: '1' },
    });
    expect(hello.capabilities).toEqual(
      expect.arrayContaining(['needsYou.list@0.4', 'needsYou.count@0.4']),
    );
    expect(await client.needsYou.count({})).toEqual({ count: 0 });
    expect(await client.needsYou.list({})).toEqual({ items: [], nextCursor: null });

    // S's transition and its event, as the run store writes them (one transaction).
    const db = core.core.db;
    seedBase(db);
    const run = tid('run', 1);
    seedRun(db, run);
    db.write((tx) => {
      tx.conn
        .prepare("update runs set status = 'held', hold_reason = 'credentials' where id = ?")
        .run(run);
      tx.conn
        .prepare(
          `insert into events (id, name, at, principal, payload)
           values (?, 'run.held', 1, 'system', ?)`,
        )
        .run(
          tid('evt', 1),
          JSON.stringify({
            runId: run,
            sessionId: SESSION,
            trigger: 'user',
            reason: 'credentials',
          }),
        );
      core?.core.feed.append(tx, [
        { topic: 'conversations', entityId: CONVERSATION, op: 'upsert' },
      ]);
    });
    expect(await client.needsYou.count({})).toMatchObject({ count: 1 });
    const { items } = await client.needsYou.list({});
    expect(items).toMatchObject([
      {
        key: `run:${run}`,
        reason: 'credentials',
        agentId: AGENT,
        title: { key: 'inbox.run_held.credentials', params: { agent: 'Ada' } },
      },
    ]);
    const inbox = await client.inbox.counts({});
    expect(inbox.needsYou).toBe(1);
  });
});
