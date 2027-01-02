import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkTranscript } from './m3-transcript';
import { checkTools } from './m3-tool-cases';
import { checkPolicy } from './m3-policy';
import type { KodaClient } from '@koda/contracts/rpc';
import { meta } from '@koda/contracts/rpc';
import { loadMockCore } from './transport';
import { validatingClient } from './validating-client';

/**
 * M3 shape cases of the mock Core (L28 §5.4, L30 §5.2), mock leg: every `0.4` procedure the mock
 * implements is called through the validating client, so inputs, outputs and stream items are
 * parsed with the contract schemas. Scripted runs play on fake time. The real leg of these
 * procedures belongs to the Core packages' suites.
 */

interface M3MockModule {
  createMockCore(options: { params: URLSearchParams }): {
    client: KodaClient;
    dispose(): void;
  };
  fixtureId(prefix: string, slug: string): string;
  MOCK_IMPLEMENTED: Record<string, string>;
}

const load = async () => (await loadMockCore()) as unknown as M3MockModule;

let keys = 0;
const key = () => `01JM0CK${String(++keys).padStart(19, '0')}`;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

interface Reader<T> {
  items: T[];
  errors: unknown[];
  close(): Promise<void>;
}

/** Reads a stream in the background; a frame that breaks the contract lands in `errors`. */
async function read<T>(
  open: (signal: AbortSignal) => Promise<AsyncIterable<T>>,
): Promise<Reader<T>> {
  const controller = new AbortController();
  const items: T[] = [];
  const errors: unknown[] = [];
  const iterable = await open(controller.signal);
  const done = (async () => {
    for await (const item of iterable) items.push(item);
  })().catch((error: unknown) => {
    if (!controller.signal.aborted) errors.push(error);
  });
  return {
    items,
    errors,
    close: async () => {
      controller.abort();
      await vi.advanceTimersByTimeAsync(20_000);
      await done;
    },
  };
}

async function code(promise: Promise<unknown>): Promise<string> {
  return promise.then(
    () => 'ok',
    (error: { code?: string }) => error.code ?? 'unknown',
  );
}

describe('M3 shapes on the mock Core (L28 §5.4, L30 §5.2)', () => {
  it('L30 AC 19: every 0.4 procedure the mock implements answers in the contract shapes', async () => {
    const mock = await load();
    const core = mock.createMockCore({ params: new URLSearchParams('live=on') });
    const { client, calls } = validatingClient(core.client, 'mock');
    const conversationId = mock.fixtureId('cnv', 'dm-nova') as `cnv_${string}`;
    const send = (text: string) =>
      client.sessions.send({
        conversationId,
        text,
        uploadIds: [],
        delivery: 'queue',
        idempotencyKey: key(),
      });

    const events = await read((signal) => client.sessions.events({ conversationId }, { signal }));
    const live = await read((signal) => client.agents.live({}, { signal }));
    const status = await read((signal) =>
      client.status.watch({ clientId: 'c1', visible: true, focused: true }, { signal }),
    );

    // Reads of a seeded conversation.
    expect(await client.sessions.list({ conversationId })).toHaveLength(1);
    const commands = await client.chat.slashCommands({ conversationId });
    const names = commands.map((command) => command.name);
    expect(names).toContain('/remember');
    expect(names).toContain('/compact');
    expect(await client.context.usage({ conversationId })).toMatchObject({
      canCompact: true,
      managedBy: 'claude-cli',
      source: 'unknown',
    });
    const page = await client.messages.list({ conversationId, limit: 50 });
    const first = page.items[0];
    if (!first) throw new Error('the fixture conversation has messages');
    await client.messages.around({ conversationId, messageId: first.id, before: 5, after: 5 });
    await client.messages.search({ conversationId, q: 'a' });
    await client.messages.versions({ messageId: first.id });
    await client.messages.react({
      messageId: first.id,
      emoji: '+1',
      on: true,
      idempotencyKey: key(),
    });

    // A scripted reply plays through.
    const reply = await send('fixture:textReply');
    await client.runs.get({ id: reply.value.runId });
    await client.runs.listActive({});
    await client.runs.liveFacts({ agentId: mock.fixtureId('agt', 'nova') as `agt_${string}` });
    await vi.advanceTimersByTimeAsync(20_000);
    expect((await client.runs.get({ id: reply.value.runId })).state).toBe('completed');

    // Run controls: a long reply with two queued behind it.
    const long = await send('fixture:longReply');
    const queuedA = await send('fixture:textReply');
    const queuedB = await send('fixture:textReply');
    expect(queuedA.value.disposition).toBe('queued');
    const waiting = await client.system.v1.listRuns({ states: ['queued'] });
    expect(waiting.items.map((row) => row.runId)).toEqual([
      queuedA.value.runId,
      queuedB.value.runId,
    ]);
    expect(await client.system.v1.stopRuns({ runIds: [] })).toEqual({ stopped: 0 });
    await vi.advanceTimersByTimeAsync(1_500);
    await client.runs.pause({ runId: long.value.runId, idempotencyKey: key() });
    await client.runs.resume({ runId: long.value.runId, idempotencyKey: key() });
    await client.runs.promote({ runId: queuedB.value.runId, idempotencyKey: key() });
    await client.runs.removeQueued({ runId: queuedA.value.runId, idempotencyKey: key() });
    await client.runs.stop({ conversationId, idempotencyKey: key() });
    await client.queue.continue({ conversationId, idempotencyKey: key() });
    await vi.advanceTimersByTimeAsync(30_000);
    const retry = await client.runs.retry({ runId: reply.value.runId, idempotencyKey: key() });
    expect(retry.value.rewound).toBe(true);
    const retried = await client.runs.get({ id: retry.value.runId });
    if (!retried.inputMessageId) throw new Error('missing prompt of the new branch');
    await vi.advanceTimersByTimeAsync(30_000);

    // An approval: pending, then answered; the run completes.
    const asking = await send('fixture:writeNeedsApproval');
    await vi.advanceTimersByTimeAsync(10_000);
    const pending = await client.approvals.list({ state: 'pending' });
    const approval = pending.items[0];
    if (!approval) throw new Error('the approval fixture asks');
    await client.approvals.get({ approvalId: approval.id });
    if (!approval.stepId || !approval.sessionId)
      throw new Error('a tool approval has a step and session');
    const call = await client.toolCalls.get({ stepId: approval.stepId });
    expect(call).toMatchObject({
      toolName: 'write_file',
      approvalId: approval.id,
      status: 'awaiting_approval',
    });
    const decisions = await client.guardrails.audit({ runId: asking.value.runId });
    expect(decisions.items[0]).toMatchObject({
      toolName: 'write_file',
      decision: 'ask',
      approvalId: approval.id,
    });
    // The requests of one agent in one conversation are one item (L25 §5.5).
    const item = (await client.inbox.list({ filter: 'needs-you' })).items.find(
      (row) => row.kind === 'decision' && row.href.startsWith(`/chat/${conversationId}`),
    );
    if (!item) throw new Error('the pending approval has an inbox item');
    const { count } = await client.needsYou.count({});
    const newest = async () => (await client.inbox.latest({}))[0];
    await client.inbox.markRead({ ids: [item.id], read: true });
    await client.inbox.markAllRead({ filter: 'all' });
    // The tab counts the rows that it lists (L25 §5.7).
    const unread = (await client.inbox.list({ filter: 'needs-you', showRead: false })).items;
    expect((await client.inbox.counts({})).needsYou).toBe(unread.length);
    const finished = (await client.inbox.list({ filter: 'finished' })).items;
    expect(finished.every((row) => row.read)).toBe(true);
    await client.inbox.snooze({ id: item.id });
    expect(await newest()).not.toMatchObject({ id: item.id });
    await client.inbox.unsnooze({ id: item.id });
    expect(await newest()).toEqual(item);
    expect((await client.needsYou.count({})).count).toBe(count);
    expect((await client.needsYou.list({ limit: 50 })).items).toHaveLength(count);
    expect(
      await code(client.approvals.retry({ approvalId: approval.id, idempotencyKey: key() })),
    ).toBe('approval.not_expired');
    expect(
      await code(
        client.approvals.continueWithout({ approvalId: approval.id, idempotencyKey: key() }),
      ),
    ).toBe('approval.not_expired');
    await client.approvals.answer({
      approvalId: approval.id,
      answer: 'allow-once',
      idempotencyKey: key(),
    });
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await client.runs.get({ id: asking.value.runId })).state).toBe('completed');

    expect((await client.toolCalls.get({ stepId: approval.stepId })).status).toBe('done');
    const output = await client.toolCalls.output({ stepId: approval.stepId });
    expect(output.totalBytes).toBeGreaterThan(0);

    // Tool inputs, guardrails, status and usage.
    expect(
      await code(
        client.toolInputs.answer({
          requestId: 'dec_01JM0CK0000000000000000001',
          optionId: 'yes',
          idempotencyKey: key(),
        }),
      ),
    ).toBe('tool.input_not_pending');
    await client.guardrails.state({});
    await client.guardrails.engageKillSwitch({ idempotencyKey: key() });
    expect(await code(send('blocked'))).toBe('guardrail.killed');
    await client.guardrails.releaseKillSwitch({ confirm: true, idempotencyKey: key() });
    await client.status.snapshot({});
    await client.status.setFocus({ clientId: 'c1', conversationId, idempotencyKey: key() });
    await client.status.setVisibility({
      clientId: 'c1',
      visible: true,
      focused: true,
      idempotencyKey: key(),
    });
    await client.usage.today({});
    const link = await client.links.preview({
      url: 'https://news.example/story',
      idempotencyKey: key(),
    });
    expect(link.value).toMatchObject({ url: 'https://news.example/story', site: 'news.example' });
    // Click-to-load remote images (L03 §3).
    await client.media.blockedRedirect({ url: 'https://img.example/a.png' });
    await client.media.allowOnce({ url: 'https://img.example/a.png', idempotencyKey: key() });
    await client.media.addHost({ host: 'img.example', idempotencyKey: key() });
    await client.media.listHosts({});
    await client.media.removeHost({ host: 'img.example', idempotencyKey: key() });

    // Retry already folded the old branch. Rewind to its replacement prompt.
    const forked = await client.conversations.fork({
      fromMessageId: first.id,
      idempotencyKey: key(),
    });
    expect(forked.value).toMatchObject({ origin: 'fork', parentConversationId: conversationId });
    await expect(
      client.sessions.rewind({ conversationId, toMessageId: reply.value.messageId, files: 'keep' }),
    ).rejects.toMatchObject({ code: 'rewind.invalid_point' });
    const rewound = await client.sessions.rewind({
      conversationId,
      toMessageId: retried.inputMessageId,
      files: 'keep',
      idempotencyKey: key(),
    });
    expect(rewound.value.composerText).toBe('fixture:textReply');

    // Delete a message and clear the session.
    await client.messages.delete({ messageId: first.id, idempotencyKey: key() });
    await client.sessions.clear({ conversationId, idempotencyKey: key() });
    await vi.advanceTimersByTimeAsync(2_000);

    await events.close();
    await live.close();
    await status.close();
    expect(events.errors).toEqual([]);
    expect(live.errors).toEqual([]);
    expect(status.errors).toEqual([]);
    expect(events.items.some((item) => item.kind === 'delta')).toBe(true);
    expect(events.items.some((item) => item.kind === 'session.switched')).toBe(true);
    expect(live.items.length).toBeGreaterThan(0);
    expect('full' in (status.items[0] ?? {})).toBe(true);
    expect(status.items.some((item) => 'patch' in item)).toBe(true);

    await checkTranscript(client);
    await checkTools(client);
    await checkPolicy(client, mock.fixtureId('agt', 'juno'));
    const connectionId = 'prv_01JM0CK0000000000000000098';
    expect(
      (await client.test.fakeModel.load({ connectionId, script: '{"turns":[]}' })).value.turns,
    ).toBe(0);
    expect((await client.test.fakeModel.calls({ connectionId })).calls).toEqual([]);
    expect(await code(client.test.crash({ process: 'renderer' }))).toBe('rpc.invalid_input');
    expect((await client.test.crash({ process: 'core' })).value.ok).toBe(true);
    expect(await code(client.system.ping({}))).toBe('core.unavailable');
    const called = new Set(calls.map((call) => call.path));
    for (const [path, since] of Object.entries(mock.MOCK_IMPLEMENTED)) {
      if (since !== '0.4') continue;
      expect(path in meta, `${path} is not a contract procedure`).toBe(true);
      expect(called.has(path), `${path} not exercised`).toBe(true);
    }
    core.dispose();
  });

  it('L30 AC 18: ?live=off sends one item per agent, then keeps agents.live silent', async () => {
    const mock = await load();
    const core = mock.createMockCore({ params: new URLSearchParams('live=off') });
    const { client } = validatingClient(core.client, 'mock');
    const live = await read((signal) => client.agents.live({}, { signal }));
    await vi.advanceTimersByTimeAsync(10_000);
    // The first items are the agents' states, as the real Core sends them (L10 §3.3); no change follows.
    const agents = (await client.agents.list({})).items;
    expect(live.items.map((item) => item.agentId).sort()).toEqual(agents.map((a) => a.id).sort());
    await live.close();
    core.dispose();
  });
});
