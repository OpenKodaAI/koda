import { describe, expect, it } from 'vitest';
import type { InboxItem } from '@koda/contracts/entities/inbox';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn, type Desktop } from './m4-fixture';

/**
 * The life of a request in the inbox of a composed Core (L25 §4.1, §5.5, ADR 0213): it says in words
 * what an agent wants, it is one row for each conversation, and it leaves however it ends.
 */

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const POLL = { timeout: 15_000 };
const HOUR = 3_600_000;

const shell = (command: string) => ({ toolCall: { name: 'shell', args: { command } } });
const write = (path: string) => ({
  toolCall: { name: 'write_file', args: { path, content: 'x' } },
});
const done = turn([{ text: 'The tests pass.' }]);

/** What the person sends to the chat. */
async function send(t: Desktop, conversationId: string): Promise<string> {
  const { value } = await t.client.sessions.send({
    conversationId: conversationId as `cnv_${string}`,
    text: 'Go',
    uploadIds: [],
    delivery: 'queue',
  });
  return value.runId ?? '';
}

/** A chat with an agent that asks before each call, and the call that it makes first. */
async function asking(t: Desktop, turns: object[]) {
  // The table decides about a command also where no sandbox can start.
  await t.client.guardrails.setAllowUnsandboxed({ value: true, acknowledge: true });
  const { agent, conversationId } = await t.chat('Iris');
  await t.load(turns);
  const runId = await send(t, conversationId);
  await t.waitForRun(runId, 'waiting_approval');
  return { agent, conversationId, runId };
}

const list = async (t: Desktop): Promise<InboxItem[]> =>
  (await t.client.inbox.list({ filter: 'all', showRead: true })).items;
const requests = async (t: Desktop) =>
  (await list(t)).filter(({ kind }) => kind === 'decision' || kind === 'failed');
const pending = async (t: Desktop, runId: string) =>
  (await t.client.approvals.list({ state: 'pending' })).items.filter((a) => a.runId === runId);
const rows = (t: Desktop) => expect.poll(async () => (await requests(t)).length, POLL);

const look = (t: Desktop, visibleRoute: string, focused = true) =>
  t.client.notifications.setPresence({
    windowId: 'w1',
    focused,
    visibleRoute,
    lastInputAt: new Date(t.clock.now()).toISOString(),
  });

describe('a request in the inbox', () => {
  it('L25 AC 39: says what is asked, and leaves once it was answered in the chat', async () => {
    const t = await desktop();
    const { agent, conversationId, runId } = await asking(t, [turn([shell('pnpm test')]), done]);
    await rows(t).toBe(1);
    const [item] = await requests(t);
    expect(item).toMatchObject({
      kind: 'decision',
      title: { key: 'inbox.decision.run', params: { agent: 'Iris', title: 'pnpm test' } },
      body: { key: 'inbox.decision_in' },
      agentId: agent.id,
      count: 1,
      read: false,
    });
    expect(item?.href).toContain(`/chat/${conversationId}`);
    expect(item?.decision?.options).toContain('allow-once');
    expect((await t.client.needsYou.list({})).items).toMatchObject([
      { title: item?.title, inboxItemId: item?.id },
    ]);
    expect(await t.client.inbox.counts({})).toMatchObject({ all: 1, needsYou: 1 });

    const [approval] = await pending(t, runId);
    if (!approval) throw new Error('no approval');
    await t.client.approvals.answer({ approvalId: approval.id, answer: 'deny' });
    await t.waitForRun(runId);
    await rows(t).toBe(0);
    // The decision stays in the chat and the audit.
    expect((await t.client.approvals.list({ state: 'answered' })).items).toMatchObject([
      { id: approval.id, answer: 'deny' },
    ]);
  });

  it('L25 AC 39: leaves when nobody answered in time, and the run says what is next', async () => {
    const t = await desktop();
    const { runId } = await asking(t, [turn([write('a.md')]), done]);
    const [approval] = await pending(t, runId);
    t.clock.advance(Date.parse(approval?.expiresAt ?? '') - t.clock.now() + 1_000);
    await t.waitForRun(runId, 'held');
    await expect
      .poll(async () => (await requests(t)).map(({ kind, variant }) => ({ kind, variant })), POLL)
      .toEqual([{ kind: 'failed', variant: 'approval-expired' }]);
  });

  it('L25 AC 39: leaves when the run is stopped', async () => {
    const t = await desktop();
    const { runId } = await asking(t, [turn([shell('pnpm test')]), done]);
    await rows(t).toBe(1);
    await t.client.runs.stop({ runId: runId as `run_${string}` });
    await t.waitForRun(runId, 'cancelled');
    await rows(t).toBe(0);
    expect(await t.client.inbox.counts({})).toMatchObject({ all: 0, needsYou: 0 });
  });

  it('L25 AC 39: is the same row after a restart, and leaves with the answer that comes then', async () => {
    const t = await desktop();
    const { runId } = await asking(t, [turn([shell('pnpm test')]), done]);
    await rows(t).toBe(1);
    const before = await requests(t);
    await t.restart();
    expect(await requests(t)).toEqual(before);
    await t.load([done]);
    const [approval] = await pending(t, runId);
    if (!approval) throw new Error('no approval');
    await t.client.approvals.answer({ approvalId: approval.id, answer: 'deny' });
    await t.waitForRun(runId);
    await rows(t).toBe(0);
  });

  it('L25 AC 40: is one row for what several runs of an agent ask there, and each answer lowers the count', async () => {
    const t = await desktop();
    const { agent, conversationId, runId } = await asking(t, [turn([shell('pnpm test')]), done]);
    // Two more that wait in the same conversation, as sub-agents of a run ask them.
    const more = ['apr_00000000000000000000000001', 'apr_00000000000000000000000002'];
    const [first] = await pending(t, runId);
    if (!first) throw new Error('no approval');
    const copy = t.db.prepare(
      `insert into approvals (id, kind, blocking, run_id, conversation_id, agent_id, tool_name,
         classes, reason_codes, details, options, requested_at, expires_at)
       select ?, kind, 0, run_id, conversation_id, agent_id, tool_name, classes, reason_codes,
         details, options, requested_at + 1, expires_at from approvals where id = ?`,
    );
    for (const id of more) copy.run(id, first.id);
    await t.restart();
    const [item, ...others] = await requests(t);
    expect(others).toEqual([]);
    expect(item).toMatchObject({
      title: { key: 'inbox.decision.many', params: { agent: 'Iris', count: 3 } },
      body: { key: 'inbox.decision.run', params: { title: 'pnpm test' } },
      count: 3,
      agentId: agent.id,
    });
    expect(item).not.toHaveProperty('decision');
    expect(item?.href).toContain(`/chat/${conversationId}`);
    expect(await t.client.inbox.counts({})).toMatchObject({ all: 1, needsYou: 1 });
    expect(await t.client.needsYou.count({})).toMatchObject({ count: 3 });

    for (const [id, left] of [
      [more[0], 2],
      [more[1], 1],
    ] as const) {
      await t.client.approvals.answer({ approvalId: id as `apr_${string}`, answer: 'deny' });
      await expect.poll(async () => (await requests(t)).map(({ count }) => count), POLL).toEqual([left]); // prettier-ignore
    }
    expect(await requests(t)).toMatchObject([
      { id: item?.id, title: { key: 'inbox.decision.run' }, decision: { approvalId: first.id } },
    ]);
  });

  it('L25 AC 42: does not also ring while its conversation is in front of the person', async () => {
    const t = await desktop();
    await look(t, '/');
    const { conversationId } = await asking(t, [turn([shell('pnpm test')]), done]);
    await rows(t).toBe(1);
    await look(t, `/chat/${conversationId}`);
    expect(await requests(t)).toEqual([]);
    expect(await t.client.inbox.counts({})).toMatchObject({ all: 0, needsYou: 0 });
    // It still waits, which the status bar and the badge say.
    expect(await t.client.needsYou.count({})).toMatchObject({ count: 1 });
    await look(t, `/chat/${conversationId}`, false);
    expect(await requests(t)).toMatchObject([{ kind: 'decision', read: false }]);
  });
});

describe('a finished run in the inbox', () => {
  const finished = async (t: Desktop) =>
    (await list(t))
      .filter(({ kind }) => kind === 'finished')
      .map(({ read, count }) => ({ read, count }));

  async function run(t: Desktop, conversationId: string) {
    await t.load([done]);
    await t.waitForRun(await send(t, conversationId));
  }

  it('L25 AC 43: is there only for work nobody watched, once for a conversation, and read by opening it', async () => {
    const t = await desktop();
    const { conversationId } = await t.chat('Iris');
    await look(t, `/chat/${conversationId}`);
    await run(t, conversationId);
    await look(t, '/tasks');
    expect(await finished(t)).toEqual([]);
    await run(t, conversationId);
    await run(t, conversationId);
    await expect.poll(() => finished(t), POLL).toEqual([{ read: false, count: 2 }]);
    await look(t, `/chat/${conversationId}`);
    expect(await finished(t)).toEqual([{ read: true, count: 2 }]);
    // The news after that replaces what was read.
    await look(t, '/tasks');
    t.clock.advance(HOUR);
    await run(t, conversationId);
    await expect.poll(() => finished(t), POLL).toEqual([{ read: false, count: 1 }]);
  });
});
