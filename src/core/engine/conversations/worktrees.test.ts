import { expect, it, onTestFinished } from 'vitest';
import { KodaError } from '../../kernel';
import { createEventStore } from '../../db';
import { migratedTestDb, projectFixture } from '../../db/testing';
import { fakeAgentDirectory, recordingBus, recordingJobs } from '../testing';
import { createConversations } from './service';

const LIST = { limit: 50 } as const;
function setup() {
  const t = migratedTestDb();
  onTestFinished(() => t.close());
  const directory = fakeAgentDirectory(t.db, t.ids);
  const events = createEventStore({ db: t.db, clock: t.clock, ids: t.ids });
  const engine = createConversations({
    ...t,
    events,
    directory,
    jobs: recordingJobs(),
    bus: recordingBus(),
    requireWorktree(id) {
      const ready = t.db.conn
        .prepare("select 1 from worktrees where id=? and state='ready' and archived_at is null")
        .get(id);
      if (!ready) throw new KodaError('code.worktree_not_found');
      return { hostId: null };
    },
  }).service;
  return { t, engine, agent: directory.add('Ada') };
}

it('links a session to its checkout, preserving identity across detail, list and feed', () => {
  const { t, engine, agent: ada } = setup();
  const worktreeId = projectFixture(t);
  const before = t.feed.head();
  const created = engine.createFromRpc(
    { kind: 'session', agentIds: [ada], worktreeId, title: 'Change tests' },
    'local-desktop',
  );
  expect(created.value).toMatchObject({
    worktreeId,
    kind: 'session',
    title: 'Change tests',
    titleSource: 'user',
  });
  expect(engine.detail(created.value.id).conversation).toEqual(created.value);
  expect(engine.list(LIST, 'local-desktop').items).toEqual([created.value]);
  const feed = t.feed.read(before);
  expect(feed.type).toBe('items');
  if (feed.type !== 'items') throw new Error('fresh feed requested a resync');
  expect(feed.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ topic: 'conversations', entityId: created.value.id }),
      expect.objectContaining({ topic: 'worktrees', entityId: worktreeId }),
    ]),
  );
  expect(created.changeSeq).toBe(t.feed.head());
  const unbound = engine.createFromRpc({ kind: 'session', agentIds: [ada] }, 'local-desktop');
  expect(unbound.value).toMatchObject({ kind: 'session', title: '', titleSource: 'derived' });
  expect(unbound.value).not.toHaveProperty('worktreeId');
  expect(unbound.value.id).not.toBe(created.value.id);
});
it('rejects unavailable or misplaced checkout links before persisting any conversation', () => {
  const { t, engine, agent } = setup();
  const agentIds = [agent];
  const worktreeId = projectFixture(t);
  const head = t.feed.head();
  expect(() => engine.create({ kind: 'dm', agentIds, worktreeId })).toThrow(
    expect.objectContaining({ code: 'rpc.invalid_input' }),
  );
  t.db.write((tx) =>
    tx.conn.prepare("update worktrees set state='missing' where id=?").run(worktreeId),
  );
  for (const id of [worktreeId, t.ids.next('wtr')]) {
    expect(() =>
      engine.createFromRpc({ kind: 'session', agentIds, worktreeId: id }, 'local-desktop'),
    ).toThrow(expect.objectContaining({ code: 'code.worktree_not_found' }));
  }
  expect(t.feed.head()).toBe(head);
  expect(t.db.conn.prepare('select name from events').all()).toEqual([]);
  expect(engine.list(LIST, 'local-desktop').items).toEqual([]);
});
