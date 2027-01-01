import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InboxItem } from '@koda/contracts/entities/inbox';
import { createEventCursors, createEventStore, type JsonValue } from '../../db';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { createNeedsYou, type NeedsYouService } from '../needs-you';
import { fakeSources, nid, relaxForeignKeys, type FakeSources } from '../needs-you/testing';
import type { InboxService } from '../ports';
import { createInbox } from '../service';
import type { RunSnapshot } from './ports';

const HOUR = 3_600_000;
const AGENT = nid('agt', 1);
const TASK = nid('tsk', 1);
const LINK = nid('tsl', 1);
const RUN = nid('run', 1);
const PARENT = nid('run', 2);
const CNV = nid('cnv', 1);
const PARENT_CNV = nid('cnv', 2);
const RULE = nid('rul', 1);
const MSG = nid('msg', 1);
const AUTOMATION = nid('aut', 1);
const ACCOUNT = nid('acc', 1);

let t: MigratedTestDb;
let sources: FakeSources;
let inbox: InboxService;
let ny: NeedsYouService;

function make(): NeedsYouService {
  return createNeedsYou({
    ...t,
    cursors: createEventCursors(t),
    inbox,
    sources,
    bus: { emit: () => {} },
    warn: (message, fields) => expect.fail(`${message} ${JSON.stringify(fields)}`),
    onFeedAppended: (handler) => t.bus.on('feed.appended', () => handler()),
  });
}

/** Stores an event as its owner does. The consumers follow at once. */
function record(name: string, payload: Record<string, JsonValue>, principal = 'system'): void {
  const events = createEventStore(t);
  t.db.write((tx) => {
    events.append(tx, { name, principal: principal as 'system', payload });
    t.feed.append(tx, [{ topic: 'tasks', entityId: TASK, op: 'upsert' }]);
  });
}

const items = (filter: 'all' | 'needs-you' = 'all'): InboxItem[] =>
  inbox.list({ filter, showRead: true }).items;
const unread = () => items().filter((item) => !item.read);
const rows = () => ny.list({}).items.map(({ key, inboxItemId }) => ({ key, inboxItemId }));
const actionsOf = (item: InboxItem | undefined) => item?.actions?.map(({ id }) => id);

beforeEach(() => {
  t = migratedTestDb();
  relaxForeignKeys(t.db);
  sources = fakeSources();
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

function run(id: string, patch: Partial<RunSnapshot> = {}): void {
  sources.runs.set(id, {
    id,
    agentId: AGENT,
    conversationId: CNV,
    status: 'running',
    resumeTo: null,
    holdReason: null,
    holdUntil: null,
    parentRunId: null,
    inputMessageId: null,
    taskId: null,
    automationRunId: null,
    changedAt: t.clock.now(),
    hasUnknownStep: false,
    ...patch,
  });
}

/** L17 holds a push and says so. */
function hold(n: number, reason = 'held_text'): void {
  const held = sources.pushes.get(TASK);
  sources.pushes.set(TASK, {
    taskId: TASK,
    linkId: LINK,
    count: (held?.count ?? 0) + 1,
    oldestAt: held?.oldestAt ?? t.clock.now(),
  });
  record('task.push_pending', {
    taskId: TASK,
    linkId: LINK,
    outboxId: nid('tso', n),
    field: 'title',
    reason,
  });
}

function settle(n: number, outcome: string, expired = false): void {
  const held = sources.pushes.get(TASK);
  if (held && held.count > 1) sources.pushes.set(TASK, { ...held, count: held.count - 1 });
  else sources.pushes.delete(TASK);
  record('task.push_resolved', {
    taskId: TASK,
    linkId: LINK,
    outboxId: nid('tso', n),
    outcome,
    expired,
  });
}

describe('held pushes', () => {
  it('L25 AC 29: three held pushes are one row and one decision with count 3, and survive a rebuild', () => {
    const since = t.clock.now();
    for (const n of [1, 2, 3]) {
      hold(n);
      t.clock.advance(1_000);
    }
    expect(unread()).toMatchObject([
      {
        kind: 'decision',
        variant: 'task-push',
        count: 3,
        href: `/tasks/${TASK}`,
        title: { key: 'inbox.task_push_pending', params: { key: 'KODA-7', source: 'Linear' } },
      },
    ]);
    expect(actionsOf(items()[0])).toEqual(['send-all', 'discard-all', 'open']);
    const before = ny.list({}).items;
    expect(before).toMatchObject([
      {
        key: `push:${TASK}`,
        reason: 'push',
        taskId: TASK,
        inboxItemId: items()[0]?.id,
        pendingSince: new Date(since).toISOString(),
      },
    ]);
    expect(inbox.counts().needsYou).toBe(1);

    ny.stop();
    t.db.write((tx) =>
      tx.conn.exec("delete from event_cursors where consumer='needs-you'; delete from needs_you"),
    );
    ny = make();
    ny.start();
    ny.rebuild();
    expect(ny.list({}).items).toEqual(before);
    expect(items()).toHaveLength(1);

    for (const n of [1, 2]) settle(n, 'pushed');
    expect(rows()).toHaveLength(1);
    settle(3, 'pushed');
    expect(rows()).toEqual([]);
    expect(unread()).toEqual([]);
    expect(actionsOf(items()[0])).toEqual(['open']);
  });

  it('L25 AC 33: a held push that turns into a conflict clears the row and the item', () => {
    hold(1);
    expect(rows()).toHaveLength(1);
    settle(1, 'replaced');
    expect(rows()).toEqual([]);
    expect(items()).toMatchObject([{ read: true, variant: 'task-push' }]);
    expect(t.db.conn.prepare('select resolved_option_id from inbox_items').pluck().get()).toBe(
      'closed',
    );
  });

  it('L25 AC 33: the event alone clears nothing while another push of the task is held', () => {
    hold(1);
    hold(2);
    settle(1, 'replaced');
    expect(rows()).toHaveLength(1);
    expect(unread()).toHaveLength(1);
  });

  it('L25 AC 35: a second held push while the decision is snoozed leaves one snoozed item', () => {
    hold(1);
    const id = items()[0]?.id ?? '';
    const { until } = inbox.snooze(id, new Date(t.clock.now() + 3 * HOUR).toISOString()).value;
    hold(2);
    expect(items()).toEqual([]);
    expect(
      t.db.conn.prepare('select id, count, snoozed_until as until from inbox_items').all(),
    ).toEqual([{ id, count: 2, until: Date.parse(until) }]);
    expect(rows()).toEqual([{ key: `push:${TASK}`, inboxItemId: id }]);
    t.clock.advance(3 * HOUR);
    expect(unread()).toMatchObject([{ id, count: 2 }]);
  });

  it('a push that was settled before the consumer got there asks for nothing', () => {
    ny.stop();
    hold(1);
    settle(1, 'pushed');
    ny.start();
    expect(items()).toEqual([]);
    expect(rows()).toEqual([]);
  });

  it('without the source of L17 there is no row and no item', () => {
    sources.heldPushes = undefined;
    hold(1);
    expect(items()).toEqual([]);
    expect(rows()).toEqual([]);
  });

  it('a push nobody answered for 30 days leaves a notice', () => {
    hold(1);
    settle(1, 'discarded', true);
    expect(unread()).toMatchObject([
      { kind: 'notice', title: { key: 'inbox.task_push_dropped' }, href: `/tasks/${TASK}` },
    ]);
  });
});

describe('tasks', () => {
  const assigned = (actor: Record<string, string>, extra: Record<string, JsonValue> = {}) =>
    record('task.assigned', {
      taskId: TASK,
      agentId: AGENT,
      startsRun: false,
      ...extra,
      actor,
    });

  it('L25 AC 30: an assignment on import is one notice', () => {
    assigned({ kind: 'system' });
    expect(items()).toMatchObject([
      {
        kind: 'notice',
        count: 1,
        href: `/tasks/${TASK}`,
        title: {
          key: 'inbox.task_assigned_on_import',
          params: { agent: 'Ada', key: 'KODA-7', source: 'Linear' },
        },
      },
    ]);
    assigned({ kind: 'system' });
    expect(items()).toMatchObject([{ count: 2 }]);
  });

  it('L25 AC 30: an assignment by the user, or one that starts a run, is no news', () => {
    assigned({ kind: 'user' });
    assigned({ kind: 'system' }, { startsRun: true });
    record('task.assigned', { taskId: TASK, startsRun: false, actor: { kind: 'system' } });
    expect(items()).toEqual([]);
  });

  it('L25 §5.2: an agent that hands a task over leaves a notice', () => {
    assigned({ kind: 'agent', agentId: AGENT });
    expect(items()).toMatchObject([{ kind: 'notice', title: { key: 'inbox.task_handoff' } }]);
  });

  it('L25 §5.2: a source that stops by itself is a failure; one the user stops is not', () => {
    const changed = (to: string, reason: string) =>
      record('task_source.changed', {
        linkId: LINK,
        source: 'linear',
        accountId: ACCOUNT,
        from: 'active',
        to,
        reason,
      });
    changed('paused', 'user');
    expect(items()).toEqual([]);
    changed('disconnected', 'account');
    expect(items()).toMatchObject([
      {
        kind: 'failed',
        href: '/settings/tasks',
        title: { params: { source: 'Linear', scope: 'Mobile' } },
      },
    ]);
  });

  it('L25 §5.2: routing that fails and a sync conflict say so', () => {
    record('task.routing_failed', { taskId: TASK, reason: 'no_lead' });
    record('task.sync_conflict', { taskId: TASK, linkId: LINK, field: 'title', kept: 'upstream' });
    expect(items().map(({ kind, title }) => [kind, 'key' in title ? title.key : ''])).toEqual([
      ['failed', 'inbox.routing_failed'],
      ['notice', 'inbox.task_sync_conflict'],
    ]);
  });
});

describe('what closes an item', () => {
  it('L25 AC 34: confirming or rejecting a pending rule reads its item', () => {
    const rule = { ruleId: RULE, agentId: AGENT, effect: 'allow', source: 'approval' };
    for (const event of ['rule.updated', 'rule.deleted']) {
      sources.rules.set(RULE, AGENT);
      record('rule.pending_confirmation', rule);
      expect(unread()).toMatchObject([{ kind: 'decision', href: '/settings/safety' }]);
      // A change that leaves it pending settles nothing.
      record('rule.updated', rule);
      expect(unread()).toHaveLength(1);
      sources.rules.delete(RULE);
      record(event, rule);
      expect(unread()).toEqual([]);
    }
    expect(items()).toHaveLength(2);
  });

  it('L25 AC 34: resuming an interrupted run reads its item', () => {
    run(RUN, { status: 'interrupted' });
    record('run.interrupted', {
      runId: RUN,
      sessionId: nid('ses', 1),
      trigger: 'user',
      autoResume: false,
    });
    expect(unread()).toMatchObject([{ variant: 'interrupted' }]);
    expect(actionsOf(items()[0])).toEqual(['resume', 'stop']);
    run(RUN, { status: 'running' });
    record('run.started', { runId: RUN, sessionId: nid('ses', 1), trigger: 'user' });
    expect(items()).toMatchObject([{ variant: 'interrupted', read: true }]);
    expect(rows()).toEqual([]);
  });
});

describe('external runtimes', () => {
  const dropped = (extra: Record<string, JsonValue>) =>
    record('bridge.message_dropped', {
      accountId: ACCOUNT,
      chatId: 'c1',
      reason: 'audience',
      count: 1,
      ...extra,
    });

  it('L05 AC 39, L25 AC 38: three refused events of one agent on one runtime and target are one item', () => {
    const at = { agentId: AGENT, runtime: 'codex', target: 'local' };
    dropped(at);
    dropped(at);
    record('automation.run_skipped', {
      automationId: AUTOMATION,
      ownerKind: 'workspace',
      automationRunId: nid('arn', 1),
      reason: 'audience',
      runtime: 'codex',
      target: 'local',
    });
    expect(items()).toMatchObject([
      {
        kind: 'failed',
        variant: 'external-runtime',
        count: 3,
        href: `/agents/${AGENT}?dialog=audience`,
        title: {
          key: 'inbox.external_runtime_unacknowledged',
          params: { agent: 'Ada', runtime: 'Codex', target: 'local' },
        },
      },
    ]);
    expect(actionsOf(items()[0])).toEqual(['review', 'open']);
    // Another runtime of the same agent is another item.
    dropped({ ...at, runtime: 'acp' });
    expect(items()).toHaveLength(2);
  });

  it('L25 AC 38: an audience drop without a runtime, and a skip for another reason, are no item', () => {
    dropped({ agentId: AGENT });
    dropped({ reason: 'rate' });
    record('automation.run_skipped', {
      automationId: AUTOMATION,
      ownerKind: 'workspace',
      automationRunId: nid('arn', 1),
      reason: 'overlap',
    });
    expect(items()).toEqual([]);
  });
});

describe('workers and finished runs', () => {
  const worker = (name: string, extra: Record<string, JsonValue> = {}) =>
    record(name, {
      workerId: RUN,
      runId: RUN,
      rootRunId: PARENT,
      depth: 1,
      agentId: AGENT,
      ...extra,
    });

  beforeEach(() => {
    run(PARENT, { conversationId: PARENT_CNV });
    run(RUN, { parentRunId: PARENT, status: 'failed' });
  });

  it('L25 AC 36: a failed worker is one item in the conversation of its caller', () => {
    record('run.failed', {
      runId: RUN,
      sessionId: nid('ses', 1),
      trigger: 'delegate',
      parentRunId: PARENT,
    });
    worker('worker.failed');
    expect(items()).toMatchObject([
      { kind: 'failed', variant: 'run-failed', count: 1, href: `/chat/${PARENT_CNV}` },
    ]);
    worker('worker.failed', { depth: 2 });
    expect(items()).toMatchObject([{ count: 1 }]);
  });

  it('L25 §5.2: only a detached worker says that it finished', () => {
    worker('worker.finished');
    expect(items()).toEqual([]);
    worker('worker.finished', { detached: true });
    expect(items()).toMatchObject([
      { kind: 'notice', title: { key: 'inbox.detached_worker_finished' } },
    ]);
  });

  const completed = (trigger: string, extra: Record<string, string> = {}) =>
    record('run.completed', { runId: RUN, sessionId: nid('ses', 1), trigger, ...extra });

  it('L25 §5.2: a run of the user or of a task that nobody watched leaves its first line', () => {
    run(RUN, { status: 'completed' });
    completed('user');
    run(RUN, { status: 'completed', taskId: TASK, conversationId: PARENT_CNV });
    completed('task');
    expect(items().map(({ kind, href, body }) => ({ kind, href, body }))).toEqual(
      expect.arrayContaining([
        { kind: 'finished', href: `/chat/${CNV}`, body: { raw: 'Done.' } },
        { kind: 'finished', href: `/tasks/${TASK}`, body: { raw: 'Done.' } },
      ]),
    );
  });

  it('L25 §5.2: a run on screen, a worker and an automation leave none', () => {
    run(RUN, { status: 'completed' });
    sources.viewing = (href) => href === `/chat/${CNV}`;
    completed('user');
    sources.viewing = () => false;
    completed('delegate');
    completed('user', { parentRunId: PARENT });
    run(RUN, { status: 'completed', automationRunId: nid('arn', 1) });
    completed('automation');
    expect(items()).toEqual([]);
  });

  const said = { messageId: MSG, conversationId: CNV, agentId: AGENT, text: '@you' };

  it('L25 §5.2, R5678: an agent that calls the person leaves a mention in place of the end of its run', () => {
    run(RUN, { status: 'completed' });
    sources.mentions.inRun = (id) => (id === RUN ? said : undefined);
    completed('user');
    completed('channel');
    completed('delegate', { parentRunId: PARENT });
    expect(items()).toMatchObject([
      {
        kind: 'mention',
        count: 3,
        title: { key: 'inbox.mention', params: { place: 'Launch' } },
        href: `/chat/${CNV}?message=${MSG}`,
      },
    ]);
  });

  it('L25 §5.2, R5678: a mention on screen leaves nothing', () => {
    run(RUN, { status: 'completed' });
    sources.mentions.inRun = () => said;
    sources.viewing = (href) => href === `/chat/${CNV}`;
    completed('user');
    expect(items()).toEqual([]);
  });

  it('L25 §5.2, R5678: a comment of an agent can call the person too, and one of a person does not', () => {
    const comment = (actor: Record<string, string>) =>
      record('task.commented', { taskId: TASK, eventId: nid('tev', 1), actor, mentions: [] });
    sources.mentions.inComment = () => ({ agentId: AGENT, text: '@you, look.' });
    comment({ kind: 'user' });
    expect(items()).toEqual([]);
    comment({ kind: 'agent', agentId: AGENT });
    expect(items()).toMatchObject([
      {
        kind: 'mention',
        title: { key: 'inbox.task_mention', params: { key: 'KODA-7' } },
        body: { raw: '@you, look.' },
        href: `/tasks/${TASK}`,
      },
    ]);
  });
});
