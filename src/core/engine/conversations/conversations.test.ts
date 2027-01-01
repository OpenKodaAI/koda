import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConversationSchema } from '@koda/contracts/entities/conversation';
import { createEventStore } from '../../db';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { fakeAgentDirectory, recordingBus, recordingJobs } from '../testing';
import { PURGE_AFTER_MS, PURGE_JOB_KIND } from './status';
import { createConversations } from './service';

let t: MigratedTestDb;
let directory: ReturnType<typeof fakeAgentDirectory>;
let bus: ReturnType<typeof recordingBus>;
let jobs: ReturnType<typeof recordingJobs>;
let engine: ReturnType<typeof createConversations>['service'];

beforeEach(() => {
  t = migratedTestDb();
  directory = fakeAgentDirectory(t.db, t.ids);
  bus = recordingBus();
  jobs = recordingJobs();
  const events = createEventStore({ db: t.db, clock: t.clock, ids: t.ids });
  engine = createConversations({ ...t, events, directory, jobs, bus }).service;
});
afterEach(() => t.close());

const LIST = { limit: 50 } as const;
const storedEvents = () =>
  t.db.conn.prepare('select name from events order by seq').pluck().all() as string[];

describe('create and openDm (L06 §3.2, §5.10)', () => {
  it('opens one DM per agent, titled with the agent name, and reuses it', () => {
    const ada = directory.add('Ada');
    const first = engine.openDm(ada);
    expect(first.created).toBe(true);
    expect(ConversationSchema.parse(first.conversation)).toMatchObject({
      kind: 'dm',
      title: 'Ada',
      titleSource: 'derived',
      agentIds: [ada],
      leadAgentId: ada,
      origin: 'user',
      status: 'active',
      unread: 0,
      rev: 1,
      preview: '',
      autoCompact: 'inherit',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    const again = engine.openDm(ada);
    expect(again).toEqual({ conversation: first.conversation, created: false });
    expect(engine.createFromRpc({ kind: 'dm', agentIds: [ada] }, 'local-desktop').value.id).toBe(
      first.conversation.id,
    );
    expect(storedEvents()).toEqual(['conversation.created']);
  });

  it('L17 §5.3: the conversation of a task is never the DM of its agent', () => {
    const ada = directory.add('Ada');
    t.db.write((tx) => {
      tx.conn
        .prepare(
          `insert into tasks (id, key_n, title, state_id, status, rank, origin_principal, created_at,
             updated_at) values ('tsk_1', 1, 'a', 'planned', 'planned', 'a', 'system', 0, 0)`,
        )
        .run();
    });
    const create = () =>
      engine.create({ kind: 'dm', agentIds: [ada], title: 'KODA-1 · a', taskId: 'tsk_1' });
    const task = create();
    const dm = engine.openDm(ada);
    expect(dm.created).toBe(true);
    expect(dm.conversation).toMatchObject({ title: 'Ada' });
    expect(dm.conversation.id).not.toBe(task.id);
    expect(create().id).not.toBe(dm.conversation.id);
    expect(engine.openDm(ada).conversation.id).toBe(dm.conversation.id);
  });

  it('deleteDms tombstones the agent DMs only, each with its purge job (L10 §5.4 step 6)', () => {
    const ada = directory.add('Ada');
    const bob = directory.add('Bob');
    const dm = engine.openDm(ada).conversation;
    const other = engine.openDm(bob).conversation;
    expect(engine.deleteDms(ada)).toBe(1);
    expect(engine.get(dm.id)).toBeUndefined();
    expect(engine.get(other.id)?.id).toBe(other.id);
    expect(engine.deleteDms(ada)).toBe(0);
    expect(storedEvents()).toContain('conversation.deleted');
  });

  it('writes the DM inside the caller transaction', () => {
    const ada = directory.add('Ada');
    expect(() =>
      t.db.write((tx) => {
        engine.openDm(ada, tx);
        throw new Error('caller rolls back');
      }),
    ).toThrow('caller rolls back');
    expect(engine.list(LIST, 'local-desktop').items).toEqual([]);
  });

  it('refuses unknown agents and channels awaiting L19', () => {
    const ada = directory.add('Ada');
    expect(() => engine.openDm('agt_01JZZZZZZZZZZZZZZZZZZZZZZZ')).toThrow(
      expect.objectContaining({ code: 'agent.not_found' }),
    );
    expect(() =>
      engine.createFromRpc({ kind: 'channel', agentIds: [ada] }, 'local-desktop'),
    ).toThrow(expect.objectContaining({ code: 'conversation.kind_unsupported' }));
  });

  it('takes a user title and appends a conversations feed row', () => {
    const ada = directory.add('Ada');
    const before = t.feed.head();
    const result = engine.createFromRpc(
      { kind: 'dm', agentIds: [ada], title: 'Launch notes' },
      'local-desktop',
    );
    expect(result.value).toMatchObject({ title: 'Launch notes', titleSource: 'user' });
    expect(result.changeSeq).toBe(before + 1);
    expect(t.feed.read(before)).toMatchObject({
      items: [{ topic: 'conversations', entityId: result.value.id, op: 'upsert' }],
    });
  });
});

describe('conversations.list (L06 §3.1)', () => {
  it('L06 AC 46: hidden conversations are absent unless includeHidden', () => {
    const ada = directory.add('Ada');
    const visible = engine.openDm(ada).conversation;
    const hidden = engine.create({ kind: 'session', agentIds: [ada], title: 'run', hidden: true });
    expect(engine.list(LIST, 'local-desktop').items.map((c) => c.id)).toEqual([visible.id]);
    const all = engine.list({ ...LIST, includeHidden: true }, 'local-desktop').items;
    expect(all.map((c) => c.id).sort()).toEqual([visible.id, hidden.id].sort());
    expect(engine.get(hidden.id)?.hidden).toBe(true);
  });

  it('puts pinned first, then newest, and pages with a cursor', () => {
    const [a] = ['A', 'B', 'C', 'D'].map((name) => {
      const { conversation } = engine.openDm(directory.add(name));
      t.clock.advance(1000);
      return conversation;
    });
    if (!a) throw new Error('no conversation');
    engine.update({ id: a.id, pinned: true }, 'local-desktop');
    const first = engine.list({ limit: 2 }, 'local-desktop');
    expect(first.items.map((c) => c.title)).toEqual(['A', 'D']);
    expect(first.nextCursor).not.toBeNull();
    const second = engine.list({ limit: 2, cursor: first.nextCursor ?? '' }, 'local-desktop');
    expect(second.items.map((c) => c.title)).toEqual(['C', 'B']);
    expect(second.nextCursor).toBeNull();
  });

  it('filters by status and kind and rejects a foreign cursor', () => {
    const a = engine.openDm(directory.add('A')).conversation;
    engine.openDm(directory.add('B'));
    engine.archive({ id: a.id }, 'local-desktop');
    expect(engine.list({ ...LIST, status: 'archived' }, 'local-desktop').items).toHaveLength(1);
    expect(engine.list({ ...LIST, kind: 'channel' }, 'local-desktop').items).toHaveLength(0);
    expect(() => engine.list({ ...LIST, cursor: 'bm9wZQ' }, 'local-desktop')).toThrow(
      expect.objectContaining({ code: 'rpc.invalid_input' }),
    );
  });
});

describe('conversations.update (L06 §3.2, §3.4)', () => {
  it('L06 AC 48: title, autoCompact and archive each emit one conversation.updated after commit; pinned emits none; nothing is stored', () => {
    const c = engine.openDm(directory.add('Ada')).conversation;
    const changes = () => bus.emitted.filter((e) => e.name === 'conversation.updated');

    const titled = engine.update({ id: c.id, title: 'Renamed' }, 'local-desktop').value;
    expect(titled).toMatchObject({ title: 'Renamed', titleSource: 'user', rev: 2 });
    engine.update({ id: c.id, autoCompact: 0.75 }, 'local-desktop');
    engine.update({ id: c.id, pinned: true }, 'local-desktop');
    engine.archive({ id: c.id }, 'local-desktop');

    expect(changes().map((e) => e.payload)).toEqual([
      { conversationId: c.id, kind: 'dm', changed: ['title'] },
      { conversationId: c.id, kind: 'dm', changed: ['autoCompact'] },
      { conversationId: c.id, kind: 'dm', changed: ['archived'] },
    ]);
    expect(storedEvents()).not.toContain('conversation.updated');
    expect(storedEvents()).toEqual(['conversation.created', 'conversation.archived']);
    expect(engine.get(c.id)).toMatchObject({ autoCompact: 0.75, pinned: true, rev: 5 });
  });

  it('emits nothing when the transaction rolls back or nothing changes', () => {
    const c = engine.openDm(directory.add('Ada')).conversation;
    expect(() =>
      engine.update({ id: 'cnv_01JZZZZZZZZZZZZZZZZZZZZZZZ', title: 'x' }, 'local-desktop'),
    ).toThrow(expect.objectContaining({ code: 'conversation.not_found' }));
    const same = engine.update({ id: c.id, title: 'Ada' }, 'local-desktop');
    expect(same.value.rev).toBe(1);
    expect(bus.emitted).toEqual([]);
  });

  it('groups model fields as model and permissionMode as mode; null resets an override', () => {
    const c = engine.openDm(directory.add('Ada')).conversation;
    engine.update({ id: c.id, effort: 'high', permissionMode: 'plan', tag: 'q3' }, 'local-desktop');
    expect(bus.emitted.at(-1)?.payload).toMatchObject({ changed: ['model', 'mode'] });
    const reset = engine.update({ id: c.id, permissionMode: null, tag: null }, 'local-desktop');
    expect(reset.value).toMatchObject({ permissionMode: null, tag: null, effort: 'high' });
  });

  it('reads the access row from the override, else the lead agent (L09 §3.2)', () => {
    const c = engine.openDm(directory.add('Ada', 'auto-edit')).conversation;
    expect(engine.updateAccessRow(c.id)).toEqual({
      effectiveMode: 'auto-edit',
      inheritedMode: 'auto-edit',
      modelConnectionId: null,
      inheritedModelConnectionId: null,
    });
    engine.update({ id: c.id, permissionMode: 'plan' }, 'local-desktop');
    expect(engine.updateAccessRow(c.id)).toEqual({
      effectiveMode: 'plan',
      inheritedMode: 'auto-edit',
      modelConnectionId: null,
      inheritedModelConnectionId: null,
    });
    expect(engine.updateAccessRow('cnv_01JZZZZZZZZZZZZZZZZZZZZZZZ')).toBeUndefined();
  });
});

describe('read markers (L06 §5.10)', () => {
  it('L06 AC 26: markUnread sets the override to 1 and markRead clears it; unread is 0 without messages', () => {
    const c = engine.openDm(directory.add('Ada')).conversation;
    expect(c.unread).toBe(0);
    expect(engine.markUnread(c.id, 'local-desktop').value).toEqual({ unread: 1 });
    expect(engine.get(c.id)?.unread).toBe(1);
    const head = t.feed.head();
    const read = engine.markRead({ id: c.id }, 'local-desktop');
    expect(read.value).toEqual({ unread: 0 });
    expect(read.changeSeq).toBe(head + 1);
    expect(engine.get(c.id)).toMatchObject({ unread: 0, updatedAt: c.updatedAt });
    // Idempotent: a second markRead writes nothing.
    expect(engine.markRead({ id: c.id }, 'local-desktop').changeSeq).toBe(head + 1);
    expect(bus.emitted).toEqual([]);
  });
});

describe('status machine (L06 §4.3)', () => {
  it('archives from active or finished, reopens, and keeps unlisted transitions unchanged', () => {
    const ada = directory.add('Ada');
    const dm = engine.openDm(ada).conversation;
    expect(() => engine.finish({ id: dm.id }, 'local-desktop')).toThrow(
      expect.objectContaining({ code: 'conversation.kind_unsupported' }),
    );
    t.clock.advance(5);
    const archived = engine.archive({ id: dm.id }, 'local-desktop').value;
    expect(archived).toMatchObject({ status: 'archived', archivedAt: '2026-01-01T00:00:00.005Z' });
    expect(engine.archive({ id: dm.id }, 'local-desktop').value.rev).toBe(archived.rev);
    const reopened = engine.reopen({ id: dm.id }, 'local-desktop').value;
    expect(reopened).toMatchObject({ status: 'active', archivedAt: null, finishedAt: null });
    expect(engine.reopen({ id: dm.id }, 'local-desktop').value.rev).toBe(reopened.rev);

    const session = engine.create({ kind: 'session', agentIds: [ada], title: 'Fix CI' });
    const finished = engine.finish({ id: session.id }, 'local-desktop').value;
    expect(finished).toMatchObject({ status: 'finished', finishedAt: expect.any(String) });
    expect(engine.archive({ id: session.id }, 'local-desktop').value).toMatchObject({
      status: 'archived',
      finishedAt: finished.finishedAt,
    });
    expect(engine.finish({ id: session.id }, 'local-desktop').value.status).toBe('archived');
  });

  it('tombstones on delete, queues the purge and purges after 30 days', () => {
    const ada = directory.add('Ada');
    const dm = engine.openDm(ada).conversation;
    const result = engine.remove(dm.id, 'local-desktop');
    expect(result.value).toEqual({ ok: true });
    expect(engine.get(dm.id)).toBeUndefined();
    expect(() => engine.detail(dm.id)).toThrow(
      expect.objectContaining({ code: 'conversation.not_found' }),
    );
    expect(engine.list({ ...LIST, includeHidden: true }, 'local-desktop').items).toEqual([]);
    expect(t.feed.read(result.changeSeq - 1)).toMatchObject({
      items: [{ topic: 'conversations', entityId: dm.id, op: 'delete' }],
    });
    expect(storedEvents()).toEqual(['conversation.created', 'conversation.deleted']);
    expect(jobs.queued).toEqual([
      {
        kind: PURGE_JOB_KIND,
        runAt: t.clock.now() + PURGE_AFTER_MS,
        dedupKey: `${PURGE_JOB_KIND}:${dm.id}`,
        payload: { conversationId: dm.id },
      },
    ]);
    const rows = () => t.db.conn.prepare('select count(*) from conversations').pluck().get();
    jobs.runAll(PURGE_JOB_KIND);
    expect(rows()).toBe(1);
    t.clock.advance(PURGE_AFTER_MS);
    jobs.runAll(PURGE_JOB_KIND);
    expect(rows()).toBe(0);
    // A new DM can be opened after the old one was deleted.
    expect(engine.openDm(ada).created).toBe(true);
    expect(engine.purgeExpired()).toBe(0);
  });
});
