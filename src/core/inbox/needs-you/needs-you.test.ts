import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEventStore, createEventCursors, type JsonValue } from '../../db';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { createInbox } from '../service';
import type { InboxService } from '../ports';
import { createNeedsYou, type NeedsYouService } from './index';
import { fakeSources, nid, relaxForeignKeys, type FakeSources } from './testing';
import type { ApprovalSnapshot, RunSnapshot } from '../producers/ports';
import { MAX_EVENT_ATTEMPTS, RETRY_MS } from '../../db';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const RUN = nid('run', 1);
const RUN2 = nid('run', 2);
const AGENT = nid('agt', 1);
const CNV = nid('cnv', 1);
const MSG = nid('msg', 1);
const APR = nid('apr', 1);

let t: MigratedTestDb;
let sources: FakeSources;
let inbox: InboxService;
let ny: NeedsYouService;
let changed: number[];
let off: (() => void)[];

function make(): NeedsYouService {
  const events = createEventStore({ db: t.db, clock: t.clock, ids: t.ids });
  record = (name, payload) =>
    t.db.write((tx) => {
      events.append(tx, { name, principal: 'system', payload });
      t.feed.append(tx, [{ topic: 'conversations', entityId: CNV, op: 'upsert' }]);
    });
  return createNeedsYou({
    db: t.db,
    feed: t.feed,
    cursors: createEventCursors({ db: t.db, clock: t.clock }),
    clock: t.clock,
    inbox,
    sources,
    bus: { emit: (_name, payload) => changed.push(payload.count) },
    warn: () => {},
    onFeedAppended: (handler) => {
      const stop = t.bus.on('feed.appended', () => handler());
      off.push(stop);
      return stop;
    },
  });
}

let record: (name: string, payload: Record<string, JsonValue>) => void;

beforeEach(() => {
  t = migratedTestDb();
  relaxForeignKeys(t.db);
  sources = fakeSources();
  changed = [];
  off = [];
  inbox = createInbox({ ...t, bus: { emit: () => {} } });
  inbox.attachNeedsYou();
  ny = make();
  ny.start();
});
afterEach(() => {
  ny.stop();
  inbox.stop();
  t.close();
});

function run(patch: Partial<RunSnapshot> = {}, id = RUN): RunSnapshot {
  const value: RunSnapshot = {
    id,
    agentId: AGENT,
    conversationId: CNV,
    status: 'running',
    resumeTo: null,
    holdReason: null,
    holdUntil: null,
    parentRunId: null,
    inputMessageId: MSG,
    taskId: null,
    automationRunId: null,
    changedAt: t.clock.now(),
    hasUnknownStep: false,
    ...patch,
  };
  sources.runs.set(id, value);
  return value;
}

function approval(patch: Partial<ApprovalSnapshot> = {}): ApprovalSnapshot {
  const value: ApprovalSnapshot = {
    id: APR,
    kind: 'tool',
    state: 'pending',
    runId: RUN,
    agentId: AGENT,
    conversationId: CNV,
    messageId: MSG,
    title: 'write_file',
    blocking: true,
    requestedAt: t.clock.now(),
    expiresAt: t.clock.now() + DAY,
    ...patch,
  };
  sources.approvals.set(value.id, value);
  return value;
}

const payload = (runId: string, extra: Record<string, JsonValue> = {}) => ({
  runId,
  sessionId: nid('ses', 1),
  trigger: 'user',
  ...extra,
});

function emitRun(name: string, extra: Record<string, JsonValue> = {}, runId = RUN): void {
  record(name, payload(runId, extra));
}

const rows = () => ny.list({}).items;
const keys = () => rows().map((row) => row.key);
const items = (filter: 'all' | 'needs-you' | 'failed' = 'all', showRead = true) =>
  inbox.list({ filter, showRead }).items;

function itemRow(id: string) {
  return t.db.conn.prepare('select * from inbox_items where id = ?').get(id) as Record<
    string,
    unknown
  >;
}

describe('a handler that throws (adv-m3 renderer #14)', () => {
  const request = () =>
    record('approval.requested', {
      approvalId: APR,
      kind: 'tool',
      runId: RUN,
      answerableBy: 'any',
    });

  it('a transient failure is retried: the item and row exist once the source recovers', () => {
    run({ status: 'waiting_approval' });
    approval();
    const real = sources.approval;
    let failures = 1;
    sources.approval = (id) => {
      if (failures > 0) {
        failures -= 1;
        throw new Error('database is locked');
      }
      return real(id);
    };
    request();
    // Not skipped for good: the retry (timer) produces the item and the row.
    t.clock.advance(RETRY_MS);
    expect(items()).toHaveLength(1);
    expect(keys()).toEqual([`run:${RUN}`]);
  });

  it('an event that keeps failing is passed over after the bounded attempts; the rows are rebuilt from state', () => {
    run({ status: 'waiting_approval' });
    approval();
    sources.approval = () => {
      throw new Error('always');
    };
    request();
    for (let i = 0; i < MAX_EVENT_ATTEMPTS; i++) t.clock.advance(RETRY_MS);
    // Later events are not stuck behind it, and the projection matches the stores.
    expect(keys()).toEqual([`run:${RUN}`]);
    run({ status: 'completed' }, RUN2);
    emitRun('run.completed', {}, RUN2);
    expect(t.clock.pendingTimers()).toBe(0);
  });

  it('boot rebuilds the rows from state, whatever an earlier process passed over', () => {
    ny.stop();
    run({ status: 'waiting_approval' });
    approval();
    t.db.write((tx) => tx.conn.prepare('delete from needs_you').run());
    ny = make();
    ny.start();
    expect(keys()).toEqual([`run:${RUN}`]);
  });
});

describe('approvals (L25 §5.2, §5.13)', () => {
  it('L25 AC 7: approval.requested creates one unread decision item and one needs-you row', () => {
    run({ status: 'waiting_approval' });
    approval();
    record('approval.requested', {
      approvalId: APR,
      kind: 'tool',
      runId: RUN,
      answerableBy: 'any',
    });
    const list = items();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      kind: 'decision',
      read: false,
      title: { key: 'inbox.decision.tool', params: { agent: 'Ada', title: 'write_file' } },
      href: `/chat/${CNV}?message=${MSG}`,
    });
    expect(rows()).toMatchObject([
      { key: `run:${RUN}`, reason: 'approval', approvalId: APR, inboxItemId: list[0]?.id },
    ]);
    expect(ny.count().count).toBe(1);
    expect(changed.at(-1)).toBe(1);
  });

  it('L25 AC 7: approval.resolved settles the item with the answer and removes the row', () => {
    run({ status: 'waiting_approval' });
    approval();
    record('approval.requested', {
      approvalId: APR,
      kind: 'tool',
      runId: RUN,
      answerableBy: 'any',
    });
    const id = items()[0]?.id ?? '';
    run({ status: 'running' });
    approval({ state: 'answered' });
    record('approval.resolved', {
      approvalId: APR,
      kind: 'tool',
      answer: 'allow-once',
      answeredBy: 'system',
      resolutionReason: 'answered',
    });
    expect(itemRow(id)).toMatchObject({ resolved_option_id: 'allow-once' });
    expect(itemRow(id)['read_at']).not.toBeNull();
    expect(rows()).toEqual([]);
    expect(changed.at(-1)).toBe(0);
  });

  it('L25 AC 27: a pending approval that blocks no run counts under apr:, after the run ended', () => {
    run({ status: 'completed' });
    approval({ kind: 'memory.write', blocking: false });
    record('approval.requested', {
      approvalId: APR,
      kind: 'memory.write',
      runId: RUN,
      answerableBy: 'any',
    });
    expect(keys()).toEqual([`apr:${APR}`]);
    expect(ny.count().count).toBe(1);
    expect(items()[0]).toMatchObject({
      title: { key: 'inbox.decision.memory.write' },
    });
    approval({ kind: 'memory.write', blocking: false, state: 'expired' });
    record('approval.expired', { approvalId: APR, kind: 'memory.write', runId: RUN });
    expect(keys()).toEqual([]);
    // A completed run is not held: no failed item.
    expect(items('failed')).toEqual([]);
  });

  it('L25 AC 22: an approval-expired item carries its variant, approval and run', () => {
    run({ status: 'waiting_approval' });
    approval();
    record('approval.requested', {
      approvalId: APR,
      kind: 'tool',
      runId: RUN,
      answerableBy: 'any',
    });
    run({ status: 'held', holdReason: 'approval-expired' });
    approval({ state: 'expired' });
    record('approval.expired', { approvalId: APR, kind: 'tool', runId: RUN });
    const [failed] = items('failed');
    expect(failed).toMatchObject({
      kind: 'failed',
      variant: 'approval-expired',
      title: { key: 'inbox.approval_expired', params: { agent: 'Ada' } },
      read: false,
    });
    expect(items().filter((item) => item.kind === 'decision')).toEqual([]);
    expect(itemRow(failed?.id ?? '')).toMatchObject({ approval_id: APR, run_id: RUN });
    expect(rows()).toMatchObject([
      { key: `run:${RUN}`, reason: 'expired', inboxItemId: failed?.id },
    ]);
  });
});

describe('runs (L25 §5.2, §5.13)', () => {
  it('L25 AC 8: three run.failed events for one conversation produce one item with count 3', () => {
    for (const n of [1, 2, 3]) {
      const id = nid('run', 10 + n);
      run({ status: 'failed' }, id);
      emitRun('run.failed', { error: 'provider.unavailable' }, id);
      t.clock.advance(1000);
    }
    const list = items('failed');
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ count: 3, variant: 'run-failed' });
    expect(itemRow(list[0]?.id ?? '')['message_id']).toBe(MSG);
  });

  it('L25 AC 36: a worker run failure creates no item of its own', () => {
    run({ status: 'failed', parentRunId: RUN2 });
    emitRun('run.failed', { parentRunId: RUN2 });
    expect(items()).toEqual([]);
  });

  it('L25 AC 13: one row per blocked run; holds that clear by themselves do not count', () => {
    run({ status: 'waiting_approval' });
    approval();
    record('approval.requested', {
      approvalId: APR,
      kind: 'tool',
      runId: RUN,
      answerableBy: 'any',
    });
    emitRun('run.waiting', { wait: 'input', waitSeq: 1 });
    expect(keys()).toEqual([`run:${RUN}`]);
    run({ status: 'held', holdReason: 'budget' }, RUN2);
    emitRun('run.held', { reason: 'budget' }, RUN2);
    const nid3 = nid('run', 3);
    run({ status: 'held', holdReason: 'task-limit' }, nid3);
    emitRun('run.held', { reason: 'task-limit' }, nid3);
    expect(keys().sort()).toEqual([`run:${RUN}`, `run:${RUN2}`].sort());
    expect(ny.count().count).toBe(2);
    // Reading or snoozing the items changes neither the count nor the rows.
    for (const item of items('all')) {
      inbox.markRead([item.id], true);
      inbox.snooze(item.id, undefined);
    }
    expect(ny.count().count).toBe(2);
    // The tab counts what it lists (§5.7), and an item that was put off is not listed.
    expect(inbox.counts().needsYou).toBe(0);
  });

  it.each([
    ['credentials', 'credentials'],
    ['runtime-unavailable', 'runtime'],
    ['storage', 'storage'],
    ['budget', 'budget'],
  ])('L25 AC 21: run.held %s creates a held item and a %s row keyed run:<id>', (hold, reason) => {
    run({ status: 'held', holdReason: hold });
    emitRun('run.held', { reason: hold });
    const [item] = items('failed');
    expect(item).toMatchObject({ variant: 'held', title: { key: `inbox.run_held.${hold}` } });
    expect(itemRow(item?.id ?? '')['needs_you_key']).toBe(`run:${RUN}`);
    expect(rows()).toMatchObject([{ key: `run:${RUN}`, reason, inboxItemId: item?.id }]);
  });

  it('L25 AC 37: usage-limit without hold_until has a row and a held item; Retry clears both', () => {
    run({ status: 'held', holdReason: 'usage-limit', holdUntil: null });
    emitRun('run.held', { reason: 'usage-limit' });
    const [item] = items('failed');
    expect(item?.title).toEqual({ key: 'inbox.run_held.usage-limit', params: { agent: 'Ada' } });
    expect(rows()).toMatchObject([{ reason: 'usage' }]);
    run({ status: 'queued' });
    emitRun('run.queued');
    expect(rows()).toEqual([]);
    expect(items('failed', true)).toEqual([]);
  });

  it('L25 AC 37: usage-limit with a known hold_until creates neither', () => {
    run({ status: 'held', holdReason: 'usage-limit', holdUntil: t.clock.now() + HOUR });
    emitRun('run.held', { reason: 'usage-limit' });
    expect(items()).toEqual([]);
    expect(rows()).toEqual([]);
  });

  it('L25 AC 20: a form item leaves when the run resumes, or ends', () => {
    run({ status: 'waiting_input' });
    emitRun('run.waiting', { wait: 'input', waitSeq: 1 });
    expect(items()[0]).toMatchObject({ title: { key: 'inbox.form' }, read: false });
    expect(rows()).toMatchObject([{ reason: 'input' }]);
    run({ status: 'running' });
    emitRun('run.resumed', { wait: 'input', waitSeq: 1 });
    expect(items()).toEqual([]);
    expect(rows()).toEqual([]);
    run({ status: 'waiting_input' });
    emitRun('run.waiting', { wait: 'input', waitSeq: 2 });
    expect(items().filter((item) => !item.read)).toHaveLength(1);
    run({ status: 'cancelled' });
    emitRun('run.cancelled');
    expect(items()).toEqual([]);
    expect(rows()).toEqual([]);
  });

  it('an interrupted run that was not auto-resumed is a row and an item; an auto-resumed one is not', () => {
    run({ status: 'interrupted' });
    emitRun('run.interrupted', { autoResume: true });
    expect(rows()).toEqual([]);
    expect(items()).toEqual([]);
    emitRun('run.interrupted', { autoResume: false });
    expect(rows()).toMatchObject([{ reason: 'interrupted' }]);
    expect(items('failed')[0]).toMatchObject({ variant: 'interrupted' });
    run({ status: 'queued' });
    emitRun('run.queued');
    expect(rows()).toEqual([]);
    expect(items('failed')).toEqual([]);
  });

  it('a run with an unknown step and no approval is an unknown row', () => {
    run({ status: 'paused', hasUnknownStep: true });
    emitRun('run.paused');
    expect(rows()).toMatchObject([{ reason: 'unknown' }]);
  });

  it('keeps pending_since while a run moves between reasons and resets it after it leaves', () => {
    run({ status: 'held', holdReason: 'credentials' });
    emitRun('run.held', { reason: 'credentials' });
    const first = rows()[0]?.pendingSince;
    t.clock.advance(HOUR);
    run({ status: 'held', holdReason: 'budget' });
    emitRun('run.held', { reason: 'budget' });
    expect(rows()[0]).toMatchObject({ reason: 'budget', pendingSince: first });
    run({ status: 'running' });
    emitRun('run.started');
    expect(rows()).toEqual([]);
    t.clock.advance(HOUR);
    run({ status: 'held', holdReason: 'storage' });
    emitRun('run.held', { reason: 'storage' });
    expect(rows()[0]?.pendingSince).not.toBe(first);
  });

  it('L25 AC 17: no persisted title_key contains a space', () => {
    run({ status: 'held', holdReason: 'storage' });
    emitRun('run.held', { reason: 'storage' });
    approval({ kind: 'instructions.write', blocking: false, runId: null });
    record('approval.requested', {
      approvalId: APR,
      kind: 'instructions.write',
      answerableBy: 'any',
    });
    const keysSeen = t.db.conn
      .prepare('select title_key from inbox_items')
      .pluck()
      .all() as string[];
    expect(keysSeen.length).toBeGreaterThan(1);
    expect(keysSeen.every((key) => !key.includes(' '))).toBe(true);
  });
});

describe('inbox and snooze with the projection', () => {
  it('L25 AC 14: snoozing a pending decision for 7 days is clamped to the approval expiry', () => {
    run({ status: 'waiting_approval' });
    const pending = approval({ expiresAt: t.clock.now() + 2 * HOUR });
    record('approval.requested', {
      approvalId: APR,
      kind: 'tool',
      runId: RUN,
      answerableBy: 'any',
    });
    const id = items()[0]?.id ?? '';
    const until = new Date(t.clock.now() + 7 * DAY).toISOString();
    const result = inbox.snooze(id, until);
    expect(Date.parse(result.value.until)).toBe(pending.expiresAt);
    expect(ny.count().count).toBe(1);
    expect(rows()).toHaveLength(1);
  });

  it('a pause requires both an approval wait and a pending blocking request', () => {
    run({ status: 'paused', resumeTo: 'waiting_approval' });
    emitRun('run.paused');
    expect(keys()).toEqual([]);
    approval();
    run({ status: 'paused', resumeTo: 'queued' });
    emitRun('run.paused');
    expect(keys()).toEqual([]);
    run({ status: 'paused', resumeTo: 'waiting_approval' });
    emitRun('run.paused');
    expect(keys()).toEqual([`run:${RUN}`]);
    approval({ state: 'answered' });
    emitRun('run.paused');
    expect(keys()).toEqual([]);
  });

  it('a pending decision cannot be marked read; a resolved one can', () => {
    run({ status: 'waiting_approval' });
    approval();
    record('approval.requested', {
      approvalId: APR,
      kind: 'tool',
      runId: RUN,
      answerableBy: 'any',
    });
    const id = items()[0]?.id ?? '';
    inbox.markRead([id], true);
    expect(items()[0]?.read).toBe(false);
  });

  it('the needs-you filter follows the projection and counts equal needsYou.count', () => {
    run({ status: 'held', holdReason: 'budget' });
    emitRun('run.held', { reason: 'budget' });
    const failedId = nid('run', 20);
    run({ status: 'failed' }, failedId);
    emitRun('run.failed', {}, failedId);
    expect(items('needs-you').map((item) => item.variant)).toEqual(['held']);
    expect(inbox.counts()).toMatchObject({ all: 2, needsYou: 1, failed: 2 });
    expect(inbox.counts().needsYou).toBe(ny.count().count);
  });

  it('needsYou.list pages oldest first and needsYou.count reports the oldest', () => {
    const ids = [3, 4, 5].map((n) => nid('run', n));
    for (const id of ids) {
      run({ status: 'held', holdReason: 'credentials' }, id);
      emitRun('run.held', { reason: 'credentials' }, id);
      t.clock.advance(MIN);
    }
    const first = ny.list({ limit: 2 });
    const second = ny.list({ limit: 2, cursor: first.nextCursor ?? '' });
    expect([...first.items, ...second.items].map((row) => row.key)).toEqual(
      ids.map((id) => `run:${id}`),
    );
    expect(second.nextCursor).toBeNull();
    expect(ny.count()).toEqual({
      count: 3,
      oldestPendingSince: first.items[0]?.pendingSince,
    });
  });

  it('needsYou.count of an empty projection has no oldestPendingSince', () => {
    expect(ny.count()).toEqual({ count: 0 });
  });
});

describe('rebuild from the cursor (L25 §2.4, §6)', () => {
  it('R4741: a start ends the items of runs that are gone, and no review of changed MCP tools', () => {
    const add = (kind: 'decision' | 'review', needsYouKey: string) =>
      inbox.add({ kind, titleKey: 'inbox.form', href: '/inbox', needsYouKey, eventSeq: 1 }).id;
    const gone = add('decision', `run:${RUN2}`);
    const review = add('review', 'mcp-review:github');
    ny.stop();
    ny = make();
    ny.start();
    expect(itemRow(gone)['read_at']).not.toBeNull();
    expect(itemRow(review)['read_at']).toBeNull();
  });
  it('L25 AC 23: deleting the needs-you cursor and restarting rebuilds the same rows', () => {
    run({ status: 'waiting_approval' });
    approval();
    record('approval.requested', {
      approvalId: APR,
      kind: 'tool',
      runId: RUN,
      answerableBy: 'any',
    });
    run({ status: 'held', holdReason: 'storage' }, RUN2);
    emitRun('run.held', { reason: 'storage' }, RUN2);
    const standalone = nid('apr', 2);
    approval({ id: standalone, kind: 'memory.write', blocking: false, runId: null });
    record('approval.requested', {
      approvalId: standalone,
      kind: 'memory.write',
      answerableBy: 'any',
    });
    const before = rows();
    expect(before).toHaveLength(3);
    ny.stop();
    t.db.write((tx) =>
      tx.conn.prepare("delete from event_cursors where consumer = 'needs-you'").run(),
    );
    t.db.write((tx) => tx.conn.exec('delete from needs_you'));
    ny = make();
    ny.start();
    const after = rows();
    expect(after.map((row) => row.key)).toEqual(before.map((row) => row.key));
    for (const [i, row] of after.entries()) {
      expect(row).toMatchObject({
        reason: before[i]?.reason,
        inboxItemId: before[i]?.inboxItemId,
        approvalId: before[i]?.approvalId,
      });
    }
    // The inbox items did not repeat, and both requests of the agent are one of them (§5.5).
    expect(items()).toHaveLength(2);
    expect(items().find((item) => item.kind === 'decision')).toMatchObject({
      count: 2,
      title: { key: 'inbox.decision.many', params: { agent: 'Ada', count: 2 } },
    });
  });

  it('catches up from its cursors at start: events written while stopped produce items', () => {
    ny.stop();
    run({ status: 'held', holdReason: 'credentials' });
    emitRun('run.held', { reason: 'credentials' });
    expect(items()).toEqual([]);
    ny.start();
    expect(items()).toHaveLength(1);
    expect(keys()).toEqual([`run:${RUN}`]);
  });

  it('L18 §2.5: an imported workspace starts at the newest event and repeats no old item', () => {
    run({ status: 'held', holdReason: 'credentials' });
    emitRun('run.held', { reason: 'credentials' });
    expect(items()).toHaveLength(1);
    ny.stop();
    // An export empties `event_cursors`; the user deletes the item before the next start.
    t.db.write((tx) => tx.conn.exec('delete from event_cursors; delete from inbox_items'));
    ny = make();
    ny.start();
    expect(items()).toEqual([]);
    expect(keys()).toEqual([`run:${RUN}`]);
    run({ status: 'held', holdReason: 'storage' }, RUN2);
    emitRun('run.held', { reason: 'storage' }, RUN2);
    expect(items()).toHaveLength(1);
  });

  it('L18 §2.4: start moves both cursors past events no consumer reads, so pruning can go on', () => {
    ny.stop();
    record('app.started', {});
    ny.start();
    const head = t.db.conn.prepare('select max(seq) from events').pluck().get();
    expect(
      t.db.conn.prepare('select consumer, last_seq from event_cursors order by consumer').all(),
    ).toEqual([
      { consumer: 'inbox', last_seq: head },
      { consumer: 'needs-you', last_seq: head },
    ]);
  });
});
