import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { localWork } from './m8-work';
import { LEGS, type ContractBackend } from './transport';

/** `tasks.*` (L17 §3.1, §3.2) on both legs: the same rows, the same history, the same refusals. */
const UNKNOWN = 'tsk_01JM0CK00000000000000000ZZ';
const code = (value: string) => ({ code: value });

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`tasks on the ${leg.name} Core (L17 §3)`, () => {
    let backend: ContractBackend | undefined;
    let agentId: string;
    let work: Awaited<ReturnType<typeof localWork>>;
    const client = (): KodaClient => {
      if (!backend) throw new Error(`the ${leg.name} backend did not start`);
      return backend.client;
    };
    const create = async (title: string, more: object = {}) =>
      (await client().tasks.create({ title, ...more })).value;
    const detail = (id: string) => client().tasks.get({ id });
    const codes = async (id: string) => (await detail(id)).events.map((event) => event.code);

    beforeAll(async () => {
      backend = await leg.factory(leg.name === 'mock' ? 'fresh' : 'team');
      work = await localWork(client(), 'Task bot');
      agentId = work.agent.id;
    }, 90_000);
    afterAll(async () => {
      await backend?.close();
      backend = undefined;
    });

    it('creates at the front of the first planned state with a key and one history entry', async () => {
      const first = await create('First');
      const second = await create('Second', { labels: ['Needs Copy'], priority: 'high' });
      expect(first).toMatchObject({
        status: 'planned',
        stateId: 'planned',
        source: 'koda',
        version: 1,
      });
      expect(second.labels).toEqual(['needs-copy']);
      expect(Number(second.key.slice(5))).toBe(Number(first.key.slice(5)) + 1);
      expect(await codes(first.id)).toEqual(['::created']);
      const { items } = await client().tasks.list({ filters: { states: ['planned'] } });
      expect(items.slice(0, 2).map((task) => task.id)).toEqual([second.id, first.id]);
      expect(items[0]?.events).toEqual([]);
      expect(await client().tasks.byKey({ keys: [first.key, 'KODA-999999'] })).toEqual({
        [first.key]: { id: first.id, title: 'First', status: 'planned', stateId: 'planned' },
      });
    });

    it('edits with a version and refuses an old one', async () => {
      const task = await create('Edit me');
      const dueAt = '2027-01-05T12:00:00.000Z';
      const { value } = await client().tasks.update({
        id: task.id,
        expectedVersion: task.version,
        patch: { title: 'Edited', priority: 'urgent', dueAt, labels: ['bug'] },
      });
      expect(value).toMatchObject({ title: 'Edited', priority: 'urgent', dueAt, labels: ['bug'] });
      expect(value.version).toBeGreaterThan(task.version);
      expect(new Set(value.events.map((event) => event.code))).toEqual(
        new Set(['::title', '::priority:urgent', `::due:${dueAt}`, '::labels:+bug', '::created']),
      );
      const stale = { id: task.id, expectedVersion: task.version, patch: { title: 'Lost' } };
      await expect(client().tasks.update(stale)).rejects.toMatchObject(code('db.conflict'));
      const cleared = await client().tasks.update({ id: task.id, patch: { dueAt: null } });
      expect(cleared.value.dueAt).toBeUndefined();
    });

    it('moves and reorders, and only a move to another state is history', async () => {
      const [a, b] = [await create('A'), await create('B')];
      const { value: moved } = await client().tasks.move({
        id: a.id,
        stateId: 'backlog',
        beforeId: null,
      });
      expect(moved).toMatchObject({ status: 'backlog', stateId: 'backlog' });
      await client().tasks.move({ id: b.id, stateId: 'backlog', beforeId: a.id });
      const list = () => client().tasks.list({ filters: { states: ['backlog'] } });
      expect((await list()).items.slice(-2).map((task) => task.id)).toEqual([b.id, a.id]);
      const before = await detail(b.id);
      await client().tasks.move({ id: b.id, stateId: 'backlog', beforeId: null });
      expect((await list()).items.slice(-2).map((task) => task.id)).toEqual([a.id, b.id]);
      const after = await detail(b.id);
      expect(after.version).toBe(before.version);
      expect(after.events.map((event) => event.code)).toEqual(['::status:backlog', '::created']);
      await expect(
        client().tasks.move({
          id: b.id,
          stateId: 'wfs_01JM0CK00000000000000000ZZ',
          beforeId: null,
        }),
      ).rejects.toMatchObject(code('tasks.invalid_state'));
    });

    it('hides closed tasks until they are asked for, and counts them', async () => {
      const before = await client().tasks.counts({});
      const task = await create('Finished work', { labels: ['zz-closed'] });
      await client().tasks.move({ id: task.id, stateId: 'done', beforeId: null });
      const query = 'zz-closed';
      expect((await client().tasks.list({ query })).items).toEqual([]);
      expect((await client().tasks.list({ query, showClosed: true })).items).toHaveLength(1);
      const byState = { query, filters: { states: ['done'] } };
      expect((await client().tasks.list(byState)).items).toHaveLength(1);
      const counts = await client().tasks.counts({});
      expect(counts.open).toBe(before.open);
      expect(counts.byState.done).toBe((before.byState.done ?? 0) + 1);
      expect(counts.byLabel[query]).toBe(1);
    });

    it('keeps subtasks and links in order and refuses what it cannot store', async () => {
      const { id } = await create('Parts');
      await client().tasks.addSubtask({ id, title: 'One' });
      const { value } = await client().tasks.addSubtask({ id, title: 'Two' });
      const [one, two] = value.subtasks;
      if (!one || !two) throw new Error('subtasks missing');
      await client().tasks.toggleSubtask({ id, subtaskId: one.id });
      await client().tasks.renameSubtask({ id, subtaskId: two.id, title: 'Second' });
      const sorted = await client().tasks.reorderSubtask({
        id,
        subtaskId: two.id,
        beforeId: one.id,
      });
      expect(sorted.value.subtasks.map(({ title, done }) => [title, done])).toEqual([
        ['Second', false],
        ['One', true],
      ]);
      const left = await client().tasks.removeSubtask({ id, subtaskId: two.id });
      expect(left.value.subtasks).toHaveLength(1);
      const link = { id, kind: 'url' as const, label: 'Docs', href: 'https://example.com/docs' };
      await client().tasks.addLink(link);
      const linked = await client().tasks.addLink({ ...link, label: 'Guide' });
      expect(linked.value.links).toMatchObject([{ label: 'Guide', href: link.href }]);
      for (const href of ['javascript:alert(1)', '//evil.example', '/\\evil'])
        await expect(client().tasks.addLink({ ...link, href })).rejects.toMatchObject(
          code('tasks.bad_link'),
        );
      const linkId = linked.value.links[0]?.id ?? '';
      expect((await client().tasks.removeLink({ id, linkId })).value.links).toEqual([]);
    });

    it('comments without a new version and pages the history', async () => {
      const { id, version } = await create('Talk');
      const { value } = await client().tasks.comment({ id, text: '::status:done' });
      // Text that looks like a code is still only text.
      expect(value).toMatchObject({
        code: '::comment',
        text: '::status:done',
        actor: { kind: 'user' },
      });
      const task = await detail(id);
      expect(task.version).toBe(version);
      expect(task.events[0]?.id).toBe(value.id);
      const page = await client().tasks.events({ taskId: id, limit: 1 });
      expect(page.items).toHaveLength(1);
      const next = await client().tasks.events({
        taskId: id,
        limit: 1,
        cursor: page.nextCursor ?? '',
      });
      expect(next.items.map((event) => event.code)).toEqual(['::created']);
      await expect(
        client().tasks.comment({ id, text: 'go', reopenAndStart: true }),
      ).rejects.toMatchObject(code('tasks.no_assignee'));
    });

    it('starts the assignee, follows the run and moves the task by the rules', async () => {
      const task = await create('Work');
      await expect(client().tasks.start({ id: task.id })).rejects.toMatchObject(
        code('tasks.no_assignee'),
      );
      await expect(client().tasks.stop({ id: task.id })).rejects.toMatchObject(
        code('tasks.not_running'),
      );
      await client().test.fakeModel.load({
        connectionId: work.connection.id,
        script: { turns: [{ stream: [{ text: 'Done.' }], usage: { input: 4, output: 1 } }] },
      });
      await client().tasks.update({ id: task.id, patch: { assigneeAgentId: agentId } });
      await vi.waitFor(
        async () => {
          const { development, status, events } = await detail(task.id);
          expect(development?.run).toMatchObject({ agentId, state: 'finished' });
          expect(development?.run?.href).toMatch(/^\/chat\/cnv_/);
          expect(status).toBe('in-review');
          expect(events.map((event) => event.code.replace(/:run_.*/, ''))).toEqual(
            expect.arrayContaining(['::run:started', '::run:finished', '::status:in-progress']),
          );
        },
        { timeout: 15_000, interval: 50 },
      );
      const events = (await detail(task.id)).events;
      const move = events.find((event) => event.undoable);
      expect(move).toMatchObject({ code: '::status:in-review', via: 'agent-finished' });
      const undone = await client().tasks.undoTransition({ eventId: move?.id ?? '' });
      expect(undone.value.status).toBe('in-progress');
      expect(undone.value.events.some((event) => event.id === move?.id)).toBe(false);
      const older = undone.value.events.find((event) => event.code === '::created');
      await expect(
        client().tasks.undoTransition({ eventId: older?.id ?? '' }),
      ).rejects.toMatchObject(code('tasks.undo_stale'));
    });

    it('answers what it does not know with a code', async () => {
      const { id } = await create('Refusals');
      const missing = (call: Promise<unknown>, value: string) =>
        expect(call).rejects.toMatchObject(code(value));
      await missing(detail(UNKNOWN), 'tasks.not_found');
      await missing(client().tasks.start({ id: UNKNOWN }), 'tasks.not_found');
      const nobody = 'agt_01JM0CK00000000000000000ZZ';
      await missing(create('x', { assigneeAgentId: nobody }), 'tasks.agent_not_found');
      await missing(create('x', { start: true }), 'tasks.no_assignee');
      await missing(client().tasks.createBranch({ id }), 'tasks.repo_required');
      const suggestionId = '01JM0CK00000000000000000ZZ';
      await missing(
        client().tasks.acceptLinkSuggestion({ id, suggestionId }),
        'tasks.suggestion_not_found',
      );
      await missing(client().tasks.removeLink({ id, linkId: suggestionId }), 'rpc.not_found');
    });
  });
}
