import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KodaError } from '@koda/contracts/errors';
import type { AgentLiveItem } from '@koda/contracts/entities/status';
import type { SessionStreamItem } from '@koda/contracts/entities/session-events';
import { RUN_FIXTURES } from '../../../../../../test/fixtures/runs';
import { applySessionItem, chatPhase, emptyTranscript } from '../../views/chat';
import { createMockCore, fixtureId, type MockCore } from '..';
import { MOCK_RUN_SCRIPTS, SETTLE_MS } from '.';

const dm = fixtureId('cnv', 'dm-nova');
let keys = 0;
const key = () => `01JM0CK${String(++keys).padStart(19, '0')}`;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const cores: MockCore[] = [];
function core(search = 'live=off'): MockCore {
  const mock = createMockCore({ params: new URLSearchParams(search) });
  cores.push(mock);
  return mock;
}
afterEach(() => {
  for (const mock of cores.splice(0)) mock.dispose();
});

/** Reads a stream while fake time runs for `ms`, then closes it. */
async function collect<T>(
  open: (signal: AbortSignal) => Promise<AsyncIterable<T>>,
  ms: number,
  during?: () => Promise<void>,
): Promise<T[]> {
  const controller = new AbortController();
  const items: T[] = [];
  const iterable = await open(controller.signal);
  const done = (async () => {
    for await (const item of iterable) items.push(item);
  })().catch(() => undefined);
  await vi.advanceTimersByTimeAsync(0);
  await during?.();
  await vi.advanceTimersByTimeAsync(ms);
  controller.abort();
  await vi.advanceTimersByTimeAsync(20_000);
  await done;
  return items;
}

async function send(mock: MockCore, text: string, conversationId = dm) {
  const out = await mock.client.sessions.send({
    conversationId,
    text,
    uploadIds: [],
    delivery: 'queue',
    idempotencyKey: key(),
  });
  return out.value;
}

const events = (items: SessionStreamItem[]) =>
  items.flatMap((item) => (item.kind === 'event' ? [item] : []));

async function failure(promise: Promise<unknown>): Promise<KodaError> {
  return promise.then(
    () => {
      throw new Error('expected a failure');
    },
    (error: KodaError) => error,
  );
}

describe('mock Core simulator: agents.live (L30 §5.2)', () => {
  it('L30 AC 18: with ?live=off there is one initial item per agent and no change for 10 s of fake time', async () => {
    const mock = core('live=off');
    const items = await collect<AgentLiveItem>(
      (signal) => mock.client.agents.live({}, { signal }),
      10_000,
    );
    const agents = mock.state.agents.filter((agent) => agent.state !== 'archived');
    expect(agents.length).toBeGreaterThan(0);
    // The real Core sends every agent first (L10 §3.3); the mock's first items are those, and
    // nothing follows them while the idle loop is off.
    expect(items.map((item) => item.agentId).sort()).toEqual(
      agents.map((agent) => agent.id).sort(),
    );
  });

  it('an agent no run touched shows its stored mood in the initial item', async () => {
    const mock = core('live=off');
    const items = await collect<AgentLiveItem>(
      (signal) => mock.client.agents.live({}, { signal }),
      0,
    );
    for (const item of items) {
      const agent = mock.state.agent(item.agentId);
      expect(item).toMatchObject({ mood: agent.mood, activity: null, workingCount: 0 });
    }
  });

  it('L30 AC 18: with ?live=on there is at least one agents.live change in 10 s', async () => {
    const mock = core('live=on');
    const items = await collect<AgentLiveItem>(
      (signal) => mock.client.agents.live({}, { signal }),
      10_000,
    );
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((item, i) => i === 0 || item.seq > (items[i - 1]?.seq ?? 0))).toBe(true);
  });

  it('resumes agents.live after a seq without repeating items', async () => {
    const mock = core('live=on');
    const first = await collect<AgentLiveItem>(
      (signal) => mock.client.agents.live({}, { signal }),
      5_000,
    );
    const last = first[first.length - 1]?.seq ?? 0;
    const again = await collect<AgentLiveItem>(
      (signal) => mock.client.agents.live({ after: last }, { signal }),
      0,
    );
    expect(again.every((item) => item.seq > last)).toBe(true);
  });

  it('the idle loop rests while the window is hidden', async () => {
    const mock = core('live=on');
    mock.sim.setHidden(true);
    await vi.advanceTimersByTimeAsync(5_000);
    const items = await collect<AgentLiveItem>(
      (signal) =>
        mock.client.agents.live({ after: mock.sim.live.snapshot().at(-1)?.seq ?? 0 }, { signal }),
      60_000,
    );
    expect(items).toEqual([]);
  });
});

describe('mock Core simulator: sessions.send (L30 §5.2)', () => {
  it('L30 AC 19: sessions.send produces run.started, a text delta, a block snapshot and run.completed', async () => {
    const mock = core();
    let sent: Awaited<ReturnType<typeof send>> | undefined;
    const items = await collect<SessionStreamItem>(
      (signal) => mock.client.sessions.events({ conversationId: dm }, { signal }),
      30_000,
      async () => {
        sent = await send(mock, 'fixture:textReply');
      },
    );
    expect(sent?.disposition).toBe('started');
    const states = events(items)
      .filter((item) => item.type === 'run.state_changed')
      .map((item) => item.payload['to']);
    expect(states).toContain('running');
    expect(states.at(-1)).toBe('completed');
    expect(items.some((item) => item.kind === 'delta' && item.channel === 'text')).toBe(true);
    expect(events(items).some((item) => item.type === 'message.block_snapshot')).toBe(true);
    expect(events(items).some((item) => item.type === 'message.completed')).toBe(true);

    // The chat half (R-b) reads the same items: the transcript ends with the reply, idle.
    const transcript = items.reduce(applySessionItem, emptyTranscript(dm));
    expect(chatPhase(transcript)).toBe('idle');
    const last = transcript.messages.at(-1)?.blocks.find((block) => block.type === 'text');
    expect(last?.type === 'text' ? last.markdown : '').toBe('Hello! How can I help?');
    const page = await mock.client.messages.list({ conversationId: dm, limit: 5 });
    const reply = page.items.at(-1);
    const text = reply?.blocks.find((block) => block.type === 'text');
    expect(text?.type === 'text' ? text.markdown : '').toBe('Hello! How can I help?');
  });

  it('L30 AC 19: a plain message gets a canned reply through the same events', async () => {
    const mock = core();
    const items = await collect<SessionStreamItem>(
      (signal) => mock.client.sessions.events({ conversationId: dm }, { signal }),
      60_000,
      async () => {
        await send(mock, 'hello there');
      },
    );
    const states = events(items)
      .filter((item) => item.type === 'run.state_changed')
      .map((item) => item.payload['to']);
    expect(states).toContain('running');
    expect(states.at(-1)).toBe('completed');
    expect(items.some((item) => item.kind === 'delta')).toBe(true);
  });

  it('a send while a run is open is queued, and runs after the first one', async () => {
    const mock = core();
    const first = await send(mock, 'fixture:longReply');
    const second = await send(mock, 'fixture:textReply');
    expect(first.disposition).toBe('started');
    expect(second.disposition).toBe('queued');
    expect((await mock.client.runs.get({ id: second.runId })).state).toBe('queued');
    await vi.advanceTimersByTimeAsync(120_000);
    expect((await mock.client.runs.get({ id: first.runId })).state).toBe('completed');
    expect((await mock.client.runs.get({ id: second.runId })).state).toBe('completed');
  });

  it.for([true, false])(
    'L07 AC 20: a scheduled CLI compaction keeps usage unknown (stop %s)',
    async (stop) => {
      const mock = core();
      const { context, runs } = mock.client;
      const query = { conversationId: dm };
      const model = mock.state.providers.models[0];
      if (!model) throw new Error('Missing demo model');
      mock.state.conversation(dm).modelId = model.id;
      model.profile.runtime = 'codex';
      const { runId } = await send(mock, 'fixture:longReply');
      await vi.advanceTimersByTimeAsync(1_500);
      const log = mock.sim.sessions.log(dm);
      const notices = () =>
        log.messages.filter(
          ({ message }) =>
            message.notice?.kind === 'run' && message.notice.key === 'run.notice.context_compacted',
        );
      const previous = notices().length;
      expect((await context.compact(query)).value.status).toBe('scheduled');
      expect((await context.usage(query)).pendingCompaction).toBe(true);
      expect((await context.compactions(query)).items).toEqual([]);
      await expect(context.compact(query)).rejects.toMatchObject({
        code: 'context.compaction_running',
      });
      if (stop) await runs.stop({ runId });
      else await vi.advanceTimersByTimeAsync(120_000);
      expect((await runs.get({ id: runId })).state).toBe(stop ? 'cancelled' : 'completed');
      expect(await context.usage(query)).toMatchObject({
        pendingCompaction: false,
        source: 'unknown',
        usedTokens: null,
      });
      expect((await context.compactions(query)).items).toEqual([]);
      expect(notices()).toHaveLength(previous + (stop ? 0 : 1));
      expect(log.events.some((e) => e.type === 'context.compacted')).toBe(false);
    },
  );

  it('runs.stop cancels the open run with run.user_stopped', async () => {
    const mock = core();
    const sent = await send(mock, 'fixture:longReply');
    await vi.advanceTimersByTimeAsync(1_500);
    await mock.client.runs.stop({ runId: sent.runId, idempotencyKey: key() });
    const run = await mock.client.runs.get({ id: sent.runId });
    expect(run.state).toBe('cancelled');
    expect(run.error?.code).toBe('run.user_stopped');
  });

  it('a repeated idempotency key starts one run', async () => {
    const mock = core();
    const input = {
      conversationId: dm,
      text: 'fixture:textReply',
      uploadIds: [],
      delivery: 'queue' as const,
      idempotencyKey: key(),
    };
    const a = await mock.client.sessions.send(input);
    const b = await mock.client.sessions.send(input);
    expect(b.value.runId).toBe(a.value.runId);
  });

  it('refuses empty text and uploads', async () => {
    const mock = core();
    expect((await failure(send(mock, '   '))).code).toBe('message.empty');
    const upload = mock.client.sessions.send({
      conversationId: dm,
      text: 'hi',
      uploadIds: ['upl_01JM0CK0000000000000000001'],
      delivery: 'queue',
    });
    expect((await failure(upload)).code).toBe('upload.not_found');
  });
});

describe('mock Core simulator: approvals and the kill switch (L09)', () => {
  it('L08 §3.2: fixture forms validate choices and keep the first submission', async () => {
    const { client } = core();
    const conversationId = fixtureId('cnv', 'dm-juno');
    const requestId = fixtureId('frm', 'dm-juno:juno-fallback');
    const list = async () =>
      (await client.messages.list({ conversationId })).items.flatMap((row) => row.blocks);
    expect(await list()).toContainEqual(expect.objectContaining({ type: 'form', id: requestId }));
    const submit = (behavior: string) =>
      client.toolInputs.answer({ requestId, values: { behavior } });
    await expect(submit('other')).rejects.toMatchObject({ code: 'tool.input_invalid' });
    expect((await submit('cached')).value).toEqual({ ok: true });
    await expect(submit('static')).rejects.toMatchObject({ code: 'tool.input_already_answered' });
    expect(await list()).toContainEqual(
      expect.objectContaining({ id: requestId, submitted: true }),
    );
  });

  it('the approval fixture waits for an answer, then completes on allow', async () => {
    const mock = core();
    const sent = await send(mock, 'fixture:writeNeedsApproval');
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await mock.client.runs.get({ id: sent.runId })).state).toBe('waiting_approval');
    const pending = await mock.client.approvals.list({ state: 'pending' });
    const approval = pending.items[0];
    expect(approval?.runId).toBe(sent.runId);
    const { count } = await mock.client.needsYou.count({});
    expect((await mock.client.needsYou.list({})).items.map((row) => row.runId)).toContain(
      sent.runId,
    );
    if (!approval) return;
    const answered = await mock.client.approvals.answer({
      approvalId: approval.id,
      answer: 'allow-once',
      idempotencyKey: key(),
    });
    expect(answered.value.state).toBe('answered');
    expect(answered.value.answer).toBe('allow-once');
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await mock.client.runs.get({ id: sent.runId })).state).toBe('completed');
    expect((await mock.client.needsYou.count({})).count).toBe(count - 1);
  });

  it('L23 §5.5: the mock takes a grant for the session only where the question offers it', async () => {
    const mock = core();
    const sent = await send(mock, 'fixture:writeNeedsApproval');
    await vi.advanceTimersByTimeAsync(10_000);
    const [plain] = (await mock.client.approvals.list({ state: 'pending' })).items;
    if (!plain?.stepId) throw new Error('missing approval');
    const answer = (approvalId: typeof plain.id) =>
      mock.client.approvals.answer({ approvalId, answer: 'allow-session' });
    await expect(answer(plain.id)).rejects.toMatchObject({ code: 'approval.invalid_answer' });
    const offered = mock.sim.approvals.create(
      {
        run: await mock.client.runs.get({ id: sent.runId }),
        decision: { decision: 'ask', reasons: ['first_use'], alwaysOffered: false },
        classes: ['computer'],
        messageId: plain.messageId,
        stepId: plain.stepId,
        toolName: 'browser_click',
        target: null,
        sessionOffered: true,
      },
      () => undefined,
    );
    expect(offered.options).toEqual(['allow-once', 'allow-session', 'deny']);
    const said = (await answer(offered.id)).value;
    expect(said).toMatchObject({ answer: 'allow-session', ruleCreated: false, ruleId: null });
  });

  it('L09 AC 15: always-allow stores one rule and the next matching write uses it', async () => {
    const mock = core();
    const seeded = (await mock.client.guardrails.rules({})).items.map((rule) => rule.id);
    const stored = async () =>
      (await mock.client.guardrails.rules({})).items.filter((rule) => !seeded.includes(rule.id));
    await send(mock, 'fixture:writeNeedsApproval');
    await vi.advanceTimersByTimeAsync(10_000);
    const [approval] = (await mock.client.approvals.list({ state: 'pending' })).items;
    if (!approval) throw new Error('the fixture asks for its first write');
    const input = { approvalId: approval.id, answer: 'always-allow' } as const;
    expect((await mock.client.approvals.answer(input)).value.ruleCreated).toBe(true);
    await mock.client.approvals.answer(input);
    expect(await stored()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(30_000);
    const again = await send(mock, 'fixture:writeNeedsApproval');
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await mock.client.runs.get({ id: again.runId })).state).toBe('completed');
    const decisions = await mock.client.guardrails.audit({ runId: again.runId });
    expect(decisions.items[0]).toMatchObject({ decision: 'allow', reasonCodes: ['rule_allow'] });
    expect((await stored())[0]?.matchCount).toBe(1);
  });

  it('L08 §3: a background fixture streams from a byte offset until the job is killed', async () => {
    const mock = core();
    const log = mock.sim.sessions.log(dm);
    const toolCall = { name: 'shell', args: { command: 'echo hi', background: true } };
    mock.sim.runs.enqueue(
      log,
      { agentId: fixtureId('agt', 'nova'), script: { turns: [{ stream: [{ toolCall }] }] } },
      { inputMessageId: null },
    );
    await vi.advanceTimersByTimeAsync(5_000);
    const [job] = (await mock.client.shellJobs.list({ sessionId: log.sessionId })).items;
    if (!job) throw new Error('the shell script opens a job');
    const stream = await mock.client.shellJobs.output({ jobId: job.id, after: 2 });
    expect((await stream.next()).value).toEqual({ kind: 'chunk', offset: 2, text: 'echo hi\n' });
    const end = stream.next();
    await mock.client.shellJobs.kill({ jobId: job.id });
    await vi.advanceTimersByTimeAsync(1);
    expect((await end).value).toMatchObject({ kind: 'exited', status: 'killed' });
    expect((await stream.next()).done).toBe(true);
  });

  it('a shell call streams an ephemeral tool.output item (L08 §3.4)', async () => {
    const mock = core();
    const items = await collect<SessionStreamItem>(
      (signal) => mock.client.sessions.events({ conversationId: dm }, { signal }),
      30_000,
      async () => {
        await send(mock, 'fixture:shellCall');
        await vi.advanceTimersByTimeAsync(10_000);
        const [approval] = (await mock.client.approvals.list({ state: 'pending' })).items;
        if (approval)
          await mock.client.approvals.answer({
            approvalId: approval.id,
            answer: 'allow-once',
            idempotencyKey: key(),
          });
      },
    );
    const output = items.find((item) => item.kind === 'tool.output');
    expect(output?.kind === 'tool.output' ? output.text : '').toBe('$ echo hi\n');
  });

  it('the kill switch parks the open run and refuses new sends until released', async () => {
    const mock = core();
    const sent = await send(mock, 'fixture:longReply');
    await vi.advanceTimersByTimeAsync(1_500);
    await mock.client.guardrails.engageKillSwitch({ idempotencyKey: key() });
    expect((await mock.client.guardrails.state({})).killSwitch.engaged).toBe(true);
    expect((await mock.client.runs.get({ id: sent.runId })).state).toBe('paused');
    expect((await failure(send(mock, 'again'))).code).toBe('guardrail.killed');
    await mock.client.guardrails.releaseKillSwitch({ confirm: true, idempotencyKey: key() });
    expect((await mock.client.guardrails.state({})).killSwitch.engaged).toBe(false);
  });
});

describe('mock Core simulator: fixtures', () => {
  it('plays the same run scripts as test/fixtures/runs', () => {
    expect(MOCK_RUN_SCRIPTS).toEqual(RUN_FIXTURES);
  });

  it('keeps an agent busy for SETTLE_MS after a reply, then idle', async () => {
    const mock = core();
    await send(mock, 'fixture:textReply');
    await vi.advanceTimersByTimeAsync(20_000);
    const nova = fixtureId('agt', 'nova');
    expect(mock.sim.live.get(nova)?.mood).toBe('idle');
    expect(SETTLE_MS).toBe(2_400);
  });
});

describe('mock Core simulator: the idle workers of the web demo (status bar, L22 §3.2)', () => {
  it('reports the agents the data marks as busy as running, with a run id and a start', async () => {
    const mock = core();
    const snapshot = await mock.client.status.snapshot({});
    // Two fixture agents are busy by nature (working, thinking): the demo is lively as before.
    expect(snapshot.runningAgents).toBe(2);
    expect(snapshot.running).toHaveLength(2);
    for (const row of snapshot.running) {
      expect(Date.parse(row.startedAt)).toBeLessThan(Date.now() + 1);
      expect(row.conversationId).toMatch(/^cnv_/);
    }
  });

  it('an empty workspace has no worker', async () => {
    const mock = core('live=off&seed=empty');
    expect((await mock.client.status.snapshot({})).runningAgents).toBe(0);
  });

  it('a real run of the agent replaces its idle row instead of counting twice', async () => {
    const mock = core();
    const before = await mock.client.status.snapshot({});
    const nova = before.running.map((row) => row.agentId);
    await send(mock, 'fixture:longReply');
    await vi.advanceTimersByTimeAsync(3_000);
    const after = await mock.client.status.snapshot({});
    expect(after.runningAgents).toBe(new Set([...nova, fixtureId('agt', 'nova')]).size);
    expect(after.running.filter((row) => row.agentId === fixtureId('agt', 'nova'))).toHaveLength(1);
  });

  it('runs.stop rests an idle worker, and runs.retry (the Undo) sends it back to work', async () => {
    const mock = core();
    const before = await mock.client.status.snapshot({});
    const row = before.running[0];
    if (!row) throw new Error('no worker');
    await mock.client.runs.stop({ runId: row.runId });
    const stopped = await mock.client.status.snapshot({});
    expect(stopped.running.some((item) => item.runId === row.runId)).toBe(false);
    expect(stopped.runningAgents).toBe(before.runningAgents - 1);
    await mock.client.runs.retry({ runId: row.runId });
    // The live state is coalesced to one item per 250 ms.
    await vi.advanceTimersByTimeAsync(300);
    const resumed = await mock.client.status.snapshot({});
    expect(resumed.running.some((item) => item.runId === row.runId)).toBe(true);
  });

  it('L06 §5.7, R5760: a second runs.retry of an answer finds the first one', async () => {
    const mock = core();
    await send(mock, 'fixture:textReply');
    await vi.advanceTimersByTimeAsync(20_000);
    const last = async () =>
      (await mock.client.messages.list({ conversationId: dm, limit: 50 })).items
        .filter(({ author, status }) => author.kind === 'agent' && status !== 'superseded')
        .at(-1);
    const old = await last();
    if (!old) throw new Error('no answer');
    const first = await mock.client.runs.retry({ messageId: old.id, idempotencyKey: key() });
    const second = await mock.client.runs.retry({ messageId: old.id, idempotencyKey: key() });
    expect(second.value).toEqual(first.value);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await last()).toMatchObject({ versionOf: old.id });
    await expect(
      mock.client.runs.retry({ messageId: old.id, idempotencyKey: key() }),
    ).rejects.toMatchObject({ code: 'message.not_retryable' });
  });

  it('status.watch patches the running list when a worker stops', async () => {
    const mock = core();
    const row = (await mock.client.status.snapshot({})).running[0];
    if (!row) throw new Error('no worker');
    const items = await collect(
      (signal) =>
        mock.client.status.watch({ clientId: 'c1', visible: true, focused: true }, { signal }),
      3_000,
      async () => {
        await mock.client.runs.stop({ runId: row.runId });
      },
    );
    const patched = items.flatMap((item) => ('patch' in item ? [item.patch] : []));
    expect(patched.some((patch) => patch.runningAgents === 1)).toBe(true);
  });

  it('an agent that just finished is not a worker while its last mood waits to be sent', async () => {
    const mock = core();
    const agentId = fixtureId('agt', 'sage');
    const listed = async () =>
      (await mock.client.status.snapshot({})).running.some((row) => row.agentId === agentId);
    mock.sim.live.set(agentId, { mood: 'thinking', activity: null, workingCount: 1 });
    expect(await listed()).toBe(true);
    // Inside the 250 ms window: the stream still has `thinking`.
    mock.sim.live.set(agentId, { mood: 'success', activity: null, workingCount: 0 });
    expect(await listed()).toBe(false);
  });

  it('the idle simulator leaves a stopped worker alone while it rests', async () => {
    const mock = core('live=on');
    const row = (await mock.client.status.snapshot({})).running[0];
    if (!row) throw new Error('no worker');
    await mock.client.runs.stop({ runId: row.runId });
    await vi.advanceTimersByTimeAsync(60_000);
    const snapshot = await mock.client.status.snapshot({});
    expect(snapshot.running.some((item) => item.runId === row.runId)).toBe(false);
  });
});

describe('mock Core simulator: fork and rewind (L06 §5.6)', () => {
  const dmSage = fixtureId('cnv', 'dm-sage');

  async function conversation(mock: MockCore, text = 'fixture:textReply') {
    await send(mock, text, dmSage);
    await vi.advanceTimersByTimeAsync(30_000);
    return (await mock.client.messages.list({ conversationId: dmSage })).items;
  }

  it('conversations.fork copies the history up to the message into a new conversation', async () => {
    const mock = core();
    const items = await conversation(mock);
    const point = items.at(-1);
    if (!point) throw new Error('no message');
    const forked = await mock.client.conversations.fork({
      fromMessageId: point.id,
      idempotencyKey: key(),
    });
    expect(forked.value).toMatchObject({ origin: 'fork', parentConversationId: dmSage });
    expect(forked.value.title).toMatch(/\(fork\)$/);
    const copy = await mock.client.messages.list({ conversationId: forked.value.id });
    // The copies are new messages with the same words, then a forked-from notice.
    const texts = (list: typeof items) =>
      list.flatMap((m) => m.blocks.flatMap((b) => (b.type === 'text' ? [b.markdown] : [])));
    expect(texts(copy.items.slice(0, -1))).toEqual(texts(items));
    expect(copy.items.every((m) => !items.some((o) => o.id === m.id))).toBe(true);
    expect(copy.items.at(-1)?.notice).toMatchObject({ kind: 'run', key: 'run.notice.forked_from' });
    // The source is untouched, and the fork shows up in the list.
    expect((await mock.client.messages.list({ conversationId: dmSage })).items).toHaveLength(
      items.length,
    );
    const listed = await mock.client.conversations.list({});
    expect(listed.items.some((c) => c.id === forked.value.id)).toBe(true);
  });

  it('conversations.fork refuses an unknown message and a deleted one', async () => {
    const mock = core();
    const items = await conversation(mock);
    expect(
      (
        await failure(
          mock.client.conversations.fork({ fromMessageId: fixtureId('msg', 'nowhere') }),
        )
      ).code,
    ).toBe('message.not_found');
    const target = items.at(-1);
    if (!target) throw new Error('no message');
    await mock.client.messages.delete({ messageId: target.id });
    expect((await failure(mock.client.conversations.fork({ fromMessageId: target.id }))).code).toBe(
      'fork.invalid_point',
    );
  });

  it('sessions.rewind folds the messages from the target on, opens a session and returns its text', async () => {
    const mock = core();
    const items = await conversation(mock, 'fixture:textReply');
    const before = items.length;
    const user = items.filter((m) => m.author.kind === 'user').at(-1);
    if (!user) throw new Error('no user message');
    const out = await mock.client.sessions.rewind({
      conversationId: dmSage,
      toMessageId: user.id,
      files: 'keep',
      idempotencyKey: key(),
    });
    expect(out.value.composerText).toBe('fixture:textReply');
    const after = await mock.client.messages.list({ conversationId: dmSage });
    const current = after.items.filter((row) => row.branch !== 'rewound');
    expect(current).toHaveLength(before - 2);
    expect(current.some((m) => m.id === user.id)).toBe(false);
    expect(after.items.filter((row) => row.branch === 'rewound').map((row) => row.id)).toEqual(
      items.slice(-2).map((row) => row.id),
    );
    expect(after.asOf.sessionId).toBe(out.value.sessionId);
    const sessions = await mock.client.sessions.list({ conversationId: dmSage });
    expect(sessions).toHaveLength(2);
    // What was set aside is still found by search.
    const hits = await mock.client.messages.search({ conversationId: dmSage, q: 'fixture:text' });
    expect(hits.items.length).toBeGreaterThan(0);
  });

  it('sessions.rewind refuses an agent message, a busy conversation and a file restore', async () => {
    const mock = core();
    const items = await conversation(mock);
    const agent = items.find((m) => m.author.kind === 'agent');
    const user = items.filter((m) => m.author.kind === 'user').at(-1);
    if (!agent || !user) throw new Error('no messages');
    const base = { conversationId: dmSage, files: 'keep' as const };
    expect(
      (await failure(mock.client.sessions.rewind({ ...base, toMessageId: agent.id }))).code,
    ).toBe('rewind.invalid_point');
    expect(
      (
        await failure(
          mock.client.sessions.rewind({ ...base, toMessageId: user.id, files: 'restore' }),
        )
      ).code,
    ).toBe('rewind.no_checkpoint');
    await send(mock, 'fixture:longReply', dmSage);
    await vi.advanceTimersByTimeAsync(500);
    expect(
      (await failure(mock.client.sessions.rewind({ ...base, toMessageId: user.id }))).code,
    ).toBe('conversation.busy');
  });
});
