import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WriteTx } from '../../db';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { systemWriter, type TaskRunHooks, type Writer } from './index';
import { boardFixture, USER, type BoardFixture } from './testing';

let t: MigratedTestDb;
let b: BoardFixture;
beforeEach(() => {
  t = migratedTestDb();
  b = boardFixture(t);
});
afterEach(() => t.close());

const write = <T>(fn: (tx: WriteTx) => T) => t.db.write(fn);
const system = systemWriter();
const issue = {
  title: 'Broken link',
  description: '@Nova fix it',
  labels: ['Bug', '***'],
  imported: {
    source: 'github' as const,
    ref: 'rep_1#7',
    key: '#7',
    url: 'https://github.com/org/project/issues/7',
    accountId: null,
    updatedAt: 5,
  },
};
const importIssue = () => write((tx) => b.board.writes.create(tx, issue, system));

it('L17 §5.13: an imported task keeps where it came from and starts careful', async () => {
  const { id } = importIssue();
  expect(b.row(id)).toMatchObject({
    source: 'github',
    external_ref: 'rep_1#7',
    external_key: '#7',
    external_updated_at: 5,
    origin_principal: 'system',
    origin_source: 'owner',
    origin_tainted: 1,
    origin_mode_cap: 'auto-edit',
    chain_depth: 0,
  });
  expect(await b.tasks.get({ id }, USER)).toMatchObject({
    labels: ['bug'],
    external: { key: '#7', url: issue.imported.url, sync: 'synced' },
    events: [{ code: '::created:github', actor: { kind: 'system' } }],
  });
  expect(b.stored().map((event) => event.name)).toEqual(['task.created', 'task.external_linked']);
  expect(b.board.reads.imported('github', 'rep_1#7')?.id).toBe(id);
  expect(b.board.reads.imported('gitlab', 'rep_1#7')).toBeUndefined();
});

it('L17 §5.10.3: the tracker replaces its own values and never loosens the task', async () => {
  const { id } = importIssue();
  await b.tasks.update({ id, patch: { labels: ['bug', 'mine'] } }, USER);
  const agentId = b.agent('Nova');
  const careful: Writer = {
    principal: `agent:${agentId}`,
    actor: { kind: 'agent', agentId },
    run: b.run({ agentId, chainDepth: 1, mode: 'ask' }),
  };
  write((tx) => b.board.writes.edit(tx, id, { title: 'Broken links' }, careful));
  write((tx) =>
    b.board.writes.edit(
      tx,
      id,
      { title: 'Dead link', upstream: { updatedAt: 9, labels: ['docs'] } },
      system,
    ),
  );
  expect(b.row(id)).toMatchObject({
    title: 'Dead link',
    external_updated_at: 9,
    origin_tainted: 1,
    origin_mode_cap: 'ask',
    chain_depth: 2,
  });
  const task = await b.tasks.get({ id }, USER);
  expect(task.labels).toEqual(['mine', 'docs']);
  expect(task.events[0]).toMatchObject({ code: '::external:updated' });
  const { version } = b.row(id);
  write((tx) =>
    b.board.writes.edit(
      tx,
      id,
      { title: 'Dead link', upstream: { updatedAt: 11, labels: ['docs'] } },
      system,
    ),
  );
  expect(b.row(id)).toMatchObject({ version, external_updated_at: 11 });
});

it('a comment from outside keeps its author and its time, and is stored once', async () => {
  const { id } = importIssue();
  const comment = () =>
    write((tx) =>
      b.board.writes.log(
        tx,
        id,
        { code: '::comment', text: '@Nova?', external: { author: 'ana', id: 'c1', at: 3 } },
        system,
      ),
    );
  comment();
  expect(comment).toThrow();
  const { events } = await b.tasks.get({ id }, USER);
  expect(events.filter((event) => event.code === '::comment')).toMatchObject([
    { actor: { kind: 'external', name: 'ana' }, text: '@Nova?', at: '1970-01-01T00:00:00.003Z' },
  ]);
  expect(b.history(id)).toContainEqual(
    expect.objectContaining({ external_id: 'c1', mentions: '[]' }),
  );
});

it('L17 §4.3: naming nobody ends a question to the lead, and the run module hears of it', async () => {
  const lead = b.agent('Nova');
  b.setLead(lead);
  const changed = vi.fn<TaskRunHooks['changed']>(() => false);
  b.board.attachRuns({ changed, commented: vi.fn(), linkAccepted: vi.fn() });
  const { id } = (await b.tasks.create({ title: 'a', assigneeAgentId: 'lead' }, USER)).value;
  expect(b.row(id)).toMatchObject({ routing_principal: 'local-desktop', assignee_agent_id: null });
  changed.mockClear();
  await b.tasks.update({ id, patch: { assigneeAgentId: null } }, USER);
  expect(b.row(id)).toMatchObject({ routing_principal: null, version: 1 });
  expect(changed.mock.calls[0]?.[0]).toMatchObject({
    assignment: { from: null, to: null, lead: false },
  });
  await b.tasks.update({ id, patch: { assigneeAgentId: null } }, USER);
  expect(changed).toHaveBeenCalledTimes(1);
  expect(b.stored('task.assigned')).toEqual([]);
});
