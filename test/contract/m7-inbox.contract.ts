import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { RUN_FIXTURES } from '../fixtures/runs';
import { localWork } from './m8-work';
import { LEGS, type ContractBackend } from './transport';

/** `inbox.*` (L25 §3.1, §4.1, §5.4) as the inbox screen reads and changes it, on both legs. */
const UNKNOWN = 'inb_01JM0CK00000000000000000ZZ';
const wait = { timeout: 15_000 };

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`the inbox on the ${leg.name} Core (L25)`, () => {
    let backend: ContractBackend | undefined;
    let work: Awaited<ReturnType<typeof localWork>>;
    let conversationId: `cnv_${string}`;
    const client = (): KodaClient => {
      if (!backend) throw new Error(`the ${leg.name} backend did not start`);
      return backend.client;
    };
    const list = async (filter: 'all' | 'needs-you' | 'failed' | 'finished' = 'all') =>
      (await client().inbox.list({ filter })).items;
    const send = async (script: object, text: string) => {
      await client().test.fakeModel.load({ connectionId: work.connection.id, script });
      const input = { conversationId, text, uploadIds: [], delivery: 'queue' as const };
      return (await client().sessions.send(input)).value.runId;
    };

    const state = async (id: string) => (await client().runs.get({ id })).state;

    beforeAll(async () => {
      backend = await leg.factory(leg.name === 'mock' ? 'fresh' : 'team');
      work = await localWork(client(), 'Inbox bot');
      const agentIds = [work.agent.id];
      conversationId = (await client().conversations.create({ kind: 'dm', agentIds })).value.id;
    }, 90_000);
    afterAll(async () => {
      await backend?.close();
      backend = undefined;
    });

    it('L25 §4.1: a request waits unread with its options, and answering it settles the item', async () => {
      const runId = await send(RUN_FIXTURES.writeNeedsApproval, 'please write the notes');
      const find = async () => (await list()).find((row) => row.runId === runId);
      await expect.poll(find, wait).toBeDefined();
      const item = await find();
      const approvalId = item?.decision?.approvalId;
      if (!item || !approvalId) throw new Error('expected a decision');
      expect(item).toMatchObject({
        kind: 'decision',
        title: {
          key: 'inbox.decision.change',
          params: { agent: 'Inbox bot', title: 'notes.md' },
        },
        agentId: work.agent.id,
        approvalId,
        read: false,
        count: 1,
      });
      expect(item.decision?.options).toEqual(expect.arrayContaining(['allow-once', 'deny']));
      expect(item.decision?.resolvedOptionId).toBeUndefined();
      expect(item.href).toMatch(new RegExp(`^/chat/${conversationId}`));

      await client().inbox.markRead({ ids: [item.id], read: true });
      await client().inbox.markAllRead({ filter: 'all' });
      expect(await find()).toMatchObject({ read: false });
      expect((await list('needs-you')).map((row) => row.id)).toContain(item.id);

      const until = new Date(Date.parse(item.at) + 3_600_000).toISOString();
      expect((await client().inbox.snooze({ id: item.id, until })).value.until).toBe(until);
      expect(await find()).toBeUndefined();
      await client().inbox.unsnooze({ id: item.id });
      expect(await find()).toMatchObject({ read: false });

      await client().approvals.answer({ approvalId, answer: 'allow-once' });
      // The decision is in the chat and the audit; the inbox has only what waits (ADR 0213).
      await expect.poll(find, wait).toBeUndefined();
      expect((await list('needs-you')).map((row) => row.id)).not.toContain(item.id);
      // The next script is for the next run.
      await expect.poll(() => state(runId), wait).toBe('completed');
    }, 40_000);

    it('L25 AC 22: a failed run offers Retry, which runs the same work again', async () => {
      const script = { turns: [{ error: { kind: 'context_length' } }] };
      const runId = await send(script, 'this one fails');
      const find = async () => (await list('failed')).find((row) => row.runId === runId);
      await expect.poll(find, wait).toBeDefined();
      const item = await find();
      if (!item) throw new Error('expected a failed run');
      expect(item).toMatchObject({
        kind: 'failed',
        variant: 'run-failed',
        title: { key: 'inbox.run_failed', params: { agent: 'Inbox bot' } },
        read: false,
      });
      expect(item.actions?.map((action) => action.id)).toEqual(['retry', 'open']);

      const before = await client().inbox.counts({});
      await client().inbox.markRead({ ids: [item.id, UNKNOWN], read: true });
      expect(await client().inbox.counts({})).toMatchObject({
        all: before.all - 1,
        failed: before.failed - 1,
      });
      const { items } = await client().inbox.list({ filter: 'failed', showRead: false });
      expect(items.map((row) => row.id)).not.toContain(item.id);
      await client().inbox.markRead({ ids: [item.id], read: false });
      expect(await client().inbox.counts({})).toEqual(before);

      const reply = { turns: [{ stream: [{ text: 'Fine.' }], usage: { input: 1, output: 1 } }] };
      await client().test.fakeModel.load({ connectionId: work.connection.id, script: reply });
      const retried = await client().runs.retry({ runId });
      // The failure paused the queue of the conversation, and the retry continues it (R4660).
      expect(retried.value.runId).not.toBe(runId);
      await expect.poll(() => state(retried.value.runId), wait).toBe('completed');
    }, 40_000);

    it('pages, and refuses what the screen can get wrong', async () => {
      const first = await client().inbox.list({ filter: 'all', limit: 1 });
      expect(first.items).toHaveLength(1);
      expect(first.nextCursor).not.toBeNull();
      const next = { filter: 'all' as const, limit: 1, cursor: first.nextCursor ?? '' };
      const second = await client().inbox.list(next);
      expect(second.items[0]?.id).not.toBe(first.items[0]?.id);
      const id = first.items[0]?.id ?? UNKNOWN;
      const past = client().inbox.snooze({ id, until: '2020-01-01T00:00:00.000Z' });
      await expect(past).rejects.toMatchObject({ code: 'inbox.snooze_range' });
      await expect(client().inbox.snooze({ id: UNKNOWN })).rejects.toMatchObject({
        code: 'rpc.not_found',
      });
    });

    it('L25 §3.2: Clear takes the read items away and leaves what is unread', async () => {
      const rows = await list();
      const [first] = rows.filter((row) => row.kind !== 'decision');
      if (!first) throw new Error('expected an item to read');
      await client().inbox.markRead({ ids: [first.id], read: true });
      const unread = await client().inbox.counts({});
      await client().inbox.clear({ filter: 'all' });
      expect((await list()).every((row) => !row.read)).toBe(true);
      expect(await client().inbox.counts({})).toEqual(unread);
    });
  });
}
