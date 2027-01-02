import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { CreationForm } from '@koda/contracts/entities/agent';
import type { KodaClient } from '@koda/contracts/rpc';
import {
  defaultRoutes,
  startFakeProviderServer,
  type FakeProviderServer,
  type FakeReply,
  type FakeRoute,
} from '../../../../test/fake-provider-http';
import { tempDir } from '../../kernel/testing';
import { openDb } from '../../db';
import { createProcesses } from '../../processes';
import { BOOT_STABLE_AFTER_MS } from './types';
import {
  connectFakeOllama,
  createInProcessClient,
  fakeHostBridge,
  fakeOsUser,
  openTestCore,
  testKeyWrapper,
} from '../testing';

/**
 * Kill-and-reboot on a composed Core (M3 step 11, package V; L06 §6.1): a Core is abandoned the
 * way a killed process leaves its data dir (no clean-shutdown mark, lock released), a new Core
 * boots on the same directory, and boot recovery runs before any RPC is served. The model is the
 * fake provider server; `replies` scripts the next streamed answers (default: "ok").
 */

const PASS = 'recovery integration pass phrase';
const DAY_MS = 24 * 60 * 60_000;
/** A shared Windows machine can stand still for ten seconds. */
const POLL = { timeout: 20_000 };
const replies: FakeReply[] = [];
const scripted: FakeRoute = (r) =>
  r.method === 'POST' && r.path.endsWith('/chat/completions') ? replies.shift() : undefined;

let server: FakeProviderServer;
beforeAll(async () => {
  server = await startFakeProviderServer([scripted, ...defaultRoutes]);
});
afterAll(() => server.close());

const line = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
const chunk = (delta: unknown, finish: string | null = null) => ({
  id: 'chatcmpl-fake',
  object: 'chat.completion.chunk',
  created: 0,
  model: 'fake',
  choices: [{ index: 0, delta, finish_reason: finish }],
});
const usage = line({
  ...chunk({}),
  choices: [],
  usage: { prompt_tokens: 5, completion_tokens: 1 },
});
const SSE = { 'content-type': 'text/event-stream' };

/** A reply whose stream starts and never ends: the run is mid-stream when the Core dies. */
const stalled = (text: string): FakeReply => ({
  status: 200,
  headers: SSE,
  chunks: [line(chunk({ role: 'assistant', content: text }))],
  stall: true,
});

/** One tool call, then the end of the step. */
const toolCall = (name: string, args: Record<string, unknown>): FakeReply => ({
  status: 200,
  headers: SSE,
  chunks: [
    line(
      chunk({
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: 'call_1',
            type: 'function',
            function: { name, arguments: JSON.stringify(args) },
          },
        ],
      }),
    ),
    line(chunk({}, 'tool_calls')),
    usage,
    'data: [DONE]\n\n',
  ],
});

type Opened = ReturnType<typeof openTestCore>;
let cores: Opened[] = [];
let home: ReturnType<typeof tempDir> | undefined;
let data: ReturnType<typeof tempDir> | undefined;
afterEach(() => {
  for (const c of cores) {
    try {
      c.close();
    } catch {
      // abandoned already
    }
  }
  cores = [];
  replies.length = 0;
  home?.cleanup();
  data?.cleanup();
  home = undefined;
  data = undefined;
});

function boot(clockStart?: number) {
  const t = openTestCore({}, data?.path, {
    ...(clockStart === undefined ? {} : { clockStart }),
    ports: {
      hostBridge: fakeHostBridge({ 'vault.anchorRead': () => ({ unsupported: true }) }),
      keyWrapper: testKeyWrapper(),
      osUser: fakeOsUser({ homeDir: home?.path ?? '' }),
      network: { testProviderBase: server.url },
    },
  });
  cores.push(t);
  return { t, client: createInProcessClient(t.core) };
}

function form(
  model: { providerId: string; modelId: string },
  mode: 'ask' | 'full-access' = 'ask',
): CreationForm {
  return {
    templateId: null,
    name: 'Vera',
    role: 'Engineer',
    description: '',
    mascot: { seed: 'vera', shape: 'circle', hue: 'moss', accessory: 'none' },
    providerId: model.providerId,
    modelId: model.modelId,
    effort: 'medium',
    instructions: 'You write small, well-tested changes.',
    tools: [],
    skills: [],
    disabledSkills: [],
    knowledge: [],
    permissions: {
      mode,
      canSendMessages: true,
      canSpendMoney: false,
      canDeleteFiles: true,
      canPublish: false,
      audience: 'only-me',
    },
  } as CreationForm;
}

async function setup(mode: 'ask' | 'full-access' = 'ask') {
  home = tempDir('koda-recovery-home-');
  data = tempDir('koda-recovery-data-');
  const first = boot();
  await first.client.vault.setup({ method: 'passphrase', passphrase: PASS });
  const model = await connectFakeOllama(first.client, server.url);
  const agent = (await first.client.agents.create({ form: form(model, mode) })).value;
  const dm = (await first.client.conversations.create({ kind: 'dm', agentIds: [agent.id] })).value;
  return { first, agentId: agent.id, conversationId: dm.id, model };
}

/** The Core dies; a new one boots on the same data dir (recovery runs inside `openCore`). */
async function reboot(dead: Opened, options: { stable?: boolean } = {}) {
  if (options.stable) {
    dead.core.markReady();
    dead.clock.advance(BOOT_STABLE_AFTER_MS + 1_000);
  }
  dead.crash();
  const next = boot(dead.clock.now() + 1_000);
  await next.client.vault.unlock({ passphrase: PASS });
  // §6.1 step 8: the scheduler's first pass (a poke, on the fake clock).
  next.t.clock.advance(1);
  return next;
}

/** The run's model call is on the wire (its scripted reply taken): the Core is mid-stream. */
async function midStream(t: Opened, runId: string) {
  await expect
    .poll(
      () =>
        row(
          t,
          "select count(*) as n from steps where run_id = ? and kind = 'model' and status = 'running'",
          runId,
        )?.['n'],
      POLL,
    )
    .toBe(1);
  await expect.poll(() => replies.length, POLL).toBe(0);
}

const send = async (client: KodaClient, conversationId: string, text = 'hello') =>
  (
    await client.sessions.send({
      conversationId: conversationId as never,
      text,
      uploadIds: [],
      delivery: 'queue',
    })
  ).value.runId;

const row = (t: Opened, sql: string, ...args: unknown[]) =>
  t.core.db.conn.prepare(sql).get(...args) as Record<string, unknown> | undefined;
const status = (t: Opened, runId: string) =>
  row(t, 'select status from runs where id = ?', runId)?.['status'];

/** A tool call the dead Core had started (`tool.started` committed, L08 §5.3 step 5). */
function startedCall(
  t: Opened,
  runId: string,
  classes: string[],
  unknownClass: boolean,
  executor: 'koda' | 'runtime' = 'koda',
) {
  const stepId = t.ids.next('stp');
  const run = row(t, 'select session_id, agent_id from runs where id = ?', runId) as {
    session_id: string;
    agent_id: string;
  };
  t.core.db.write((tx) => {
    const ord = tx.conn
      .prepare('select coalesce(max(ord), -1) + 1 from steps where run_id = ?')
      .pluck()
      .get(runId) as number;
    tx.conn
      .prepare(
        `insert into steps (id, run_id, session_id, ord, kind, status, created_at)
         values (?, ?, ?, ?, 'tool', 'running', 0)`,
      )
      .run(stepId, runId, run.session_id, ord);
    tx.conn
      .prepare(
        `insert into tool_calls (step_id, run_id, session_id, agent_id, executor, tool_name,
           args_json, args_digest, classes, unknown_class, status, view_kind, requested_at,
           started_at)
         values (?, ?, ?, ?, ?, 'fixture_tool', '{}', ?, ?, ?, 'running', 'tool', 0, 0)`,
      )
      .run(
        stepId,
        runId,
        run.session_id,
        run.agent_id,
        executor,
        createHash('sha256').update('{}').digest('hex'),
        JSON.stringify(classes),
        unknownClass ? 1 : 0,
      );
  });
  return stepId;
}

describe('kill and reboot (composed Core, L06 §6.1)', { timeout: 60_000 }, () => {
  it('a Core killed mid-stream restarts with the run interrupted, the partial reply stopped; resume completes it', async () => {
    const { first, conversationId } = await setup();
    replies.push(stalled('Half a rep'));
    const runId = await send(first.client, conversationId);
    await midStream(first.t, runId);
    const second = await reboot(first.t);
    // Row 33 and step 5; the previous boot never became stable, so the run waits for the user.
    expect(row(second.t, 'select status, recovery_count from runs where id = ?', runId)).toEqual({
      status: 'interrupted',
      recovery_count: 1,
    });
    expect(
      row(second.t, "select status from steps where run_id = ? and kind = 'model'", runId),
    ).toEqual({ status: 'failed' });
    expect(
      row(
        second.t,
        "select status from messages where run_id = ? and author_kind = 'agent'",
        runId,
      ),
    ).toEqual({ status: 'stopped' });
    expect((await second.client.runs.get({ id: runId })).state).toBe('interrupted');
    expect(
      row(
        second.t,
        "select count(*) as n from inbox_items where run_id = ? and title_key = 'inbox.run_interrupted'",
        runId,
      ),
    ).toEqual({ n: 1 });
    // Nothing of the session log was lost: the user message and the stopped reply are there.
    const page = await second.client.messages.list({ conversationId: conversationId as never });
    expect(page.items.map((m) => m.author.kind)).toEqual(['user', 'agent', 'system']);
    expect(page.items[2]?.notice).toMatchObject({
      kind: 'run',
      key: 'run.notice.model_effort_adjusted',
    });

    await second.client.runs.resume({ runId: runId as never });
    second.t.clock.advance(1); // the scheduler's poke (L06 §5.4)
    await expect.poll(() => status(second.t, runId), POLL).toBe('completed');
  });

  it('L06 AC 18: a read-class call cut by the kill fails with run.interrupted and the run resumes on its own (safe)', async () => {
    const { first, conversationId } = await setup();
    replies.push(stalled('Reading'));
    const runId = await send(first.client, conversationId);
    await midStream(first.t, runId);
    const stepId = startedCall(first.t, runId, ['read'], false);
    const second = await reboot(first.t, { stable: true });
    expect(
      row(second.t, 'select status, error_code from tool_calls where step_id = ?', stepId),
    ).toEqual({
      status: 'failed',
      error_code: 'run.interrupted',
    });
    expect(row(second.t, 'select count(*) as n from approvals where step_id = ?', stepId)).toEqual({
      n: 0,
    });
    await expect.poll(() => status(second.t, runId), POLL).toBe('completed');
    expect(row(second.t, 'select recovery_count from runs where id = ?', runId)).toEqual({
      recovery_count: 1,
    });
  });

  it('L06 AC 17, L28 S2: a send-class and a process-set call cut by the kill are unknown, ask "Did this happen?", and block resume', async () => {
    const { first, conversationId } = await setup();
    replies.push(stalled('Sending'));
    const runId = await send(first.client, conversationId);
    await midStream(first.t, runId);
    const sent = startedCall(first.t, runId, ['send'], true);
    const shell = startedCall(first.t, runId, ['execute'], true);
    const second = await reboot(first.t, { stable: true });
    for (const stepId of [sent, shell]) {
      expect(row(second.t, 'select status from tool_calls where step_id = ?', stepId)).toEqual({
        status: 'unknown',
      });
    }
    expect(status(second.t, runId)).toBe('interrupted');
    const pending = (await second.client.approvals.list({ kind: 'outcome_unknown' })).items;
    expect(pending.map((a) => a.stepId).sort()).toEqual([sent, shell].sort());
    expect(pending[0]?.options).toEqual(['happened', 'run_again', 'skip']);
    // L06 AC 51 (attended half): an attended run's outcome_unknown approval never expires.
    expect(pending.map((a) => a.expiresAt)).toEqual([null, null]);
    // Both questions of the agent are one item in the inbox (L25 §5.5).
    const asks = async () =>
      (await second.client.inbox.list({ filter: 'needs-you' })).items
        .filter((item) => item.kind === 'decision')
        .map(({ count, href }) => ({ count, here: href.includes(conversationId) }));
    await expect.poll(asks).toEqual([{ count: 2, here: true }]);
    await expect(second.client.runs.resume({ runId: runId as never })).rejects.toMatchObject({
      code: 'run.outcome_unknown',
    });
    for (const approval of pending) {
      await second.client.approvals.answer({ approvalId: approval.id, answer: 'skip' });
    }
    expect(row(second.t, 'select status from tool_calls where step_id = ?', sent)).toEqual({
      status: 'skipped',
    });
    await expect.poll(asks).toEqual([]);
    // Neither call was started again by the Core on its own.
    expect(
      row(
        second.t,
        "select count(*) as n from session_events where type = 'tool.started' and step_id in (?, ?)",
        sent,
        shell,
      ),
    ).toEqual({ n: 0 });
    await second.client.runs.resume({ runId: runId as never });
    second.t.clock.advance(1); // the scheduler's poke (L06 §5.4)
    await expect.poll(() => status(second.t, runId), POLL).toBe('completed');
  });

  it('L06 AC 38, L08 AC 22: a native run waiting for an approval survives; the answer runs the call once', async () => {
    const { first, conversationId } = await setup();
    replies.push(toolCall('write_file', { path: 'notes.txt', content: 'written once' }));
    const runId = await send(first.client, conversationId, 'write the notes');
    await expect.poll(() => status(first.t, runId), POLL).toBe('waiting_approval');
    const second = await reboot(first.t);
    expect(status(second.t, runId)).toBe('waiting_approval');
    const [approval] = (await second.client.approvals.list({ kind: 'tool' })).items;
    expect(approval).toBeDefined();
    if (!approval) return;
    await second.client.approvals.answer({ approvalId: approval.id, answer: 'allow-once' });
    await expect.poll(() => status(second.t, runId), POLL).toBe('completed');
    expect(
      row(second.t, "select status, step_id from tool_calls where tool_name = 'write_file'"),
    ).toEqual({ status: 'done', step_id: approval.stepId });
    expect(
      row(second.t, "select count(*) as n from session_events where type = 'tool.started'"),
    ).toEqual({ n: 1 });
  });

  for (const how of ['stop', 'kill switch'] as const) {
    it(`adv-m3 r2 N2: a call the restarted Core resumes is cut by ${how}`, async () => {
      const { first, conversationId } = await setup();
      replies.push(toolCall('fixture_send_slow', { to: 'ops' }));
      const runId = await send(first.client, conversationId, 'send the note');
      await expect.poll(() => status(first.t, runId), POLL).toBe('waiting_approval');
      const second = await reboot(first.t);
      const [approval] = (await second.client.approvals.list({ kind: 'tool' })).items;
      if (!approval) throw new Error('no tool approval');
      await second.client.approvals.answer({ approvalId: approval.id, answer: 'allow-once' });
      // The parked call runs (it sleeps 60 s on the Core clock).
      const callStatus = () =>
        row(second.t, 'select status from tool_calls where step_id = ?', approval.stepId)?.[
          'status'
        ];
      await expect.poll(callStatus, POLL).toBe('running');
      if (how === 'stop') await second.client.runs.stop({ runId });
      else await second.client.guardrails.engageKillSwitch({});
      // Cut at once, without the clock moving: the call no longer runs.
      await expect.poll(callStatus, { timeout: 5_000 }).not.toBe('running');
      expect(status(second.t, runId)).toBe(how === 'stop' ? 'cancelled' : 'paused');
    });
  }

  it('adv-m3 r2 N3: a post-crash replay finishes before a fresh drive asks the model', async () => {
    const { first, conversationId } = await setup();
    replies.push(toolCall('fixture_send_slow', { to: 'ops' }));
    const runId = await send(first.client, conversationId, 'send the note');
    await expect.poll(() => status(first.t, runId), POLL).toBe('waiting_approval');
    const [sendCard] = (await first.client.approvals.list({ kind: 'tool' })).items;
    if (!sendCard) throw new Error('missing approval');
    const callStatus = (t: Opened) =>
      row(t, 'select status from tool_calls where step_id = ?', sendCard.stepId)?.['status'];
    await first.client.approvals.answer({ approvalId: sendCard.id, answer: 'allow-once' });
    await expect.poll(() => callStatus(first.t), POLL).toBe('running');
    const second = await reboot(first.t);
    const { t, client } = second;
    expect(status(t, runId)).toBe('interrupted');
    const [unknown] = (await client.approvals.list({ kind: 'outcome_unknown' })).items;
    if (!unknown) throw new Error('missing unknown outcome');
    // Each Core executes the slow fixture once. The new one is still sending on Resume.
    await client.approvals.answer({ approvalId: unknown.id, answer: 'run_again' });
    await expect.poll(() => callStatus(t), POLL).toBe('running');
    await client.runs.resume({ runId });
    t.clock.advance(1);
    await expect.poll(() => status(t, runId), POLL).toBe('running');
    // A stalled reply makes an early model request visible even if it never returns.
    const calls = () =>
      row(t, "select count(*) as n from steps where run_id=? and kind='model'", runId)?.['n'];
    replies.push(stalled('started too soon'));
    await new Promise<void>((resolve) => setImmediate(resolve));
    t.clock.advance(30_000);
    await expect.poll(() => callStatus(t), POLL).toBe('unknown');
    expect(calls()).toBe(1);
    expect(replies).toHaveLength(1);
    replies.shift();
    const [retry] = (await client.approvals.list({ kind: 'outcome_unknown', state: 'pending' }))
      .items;
    if (!retry || retry.id === unknown.id) throw new Error('missing new outcome question');
    await client.approvals.answer({ approvalId: retry.id, answer: 'skip' });
    await expect.poll(() => status(t, runId), POLL).toBe('completed');
    expect(calls()).toBe(2);
  });

  it('a Core off for longer than a pending approval lives boots; the approval expires and holds its run (row 12)', async () => {
    const { first, conversationId } = await setup();
    replies.push(toolCall('write_file', { path: 'a.txt', content: 'a' }));
    const runId = await send(first.client, conversationId, 'write it');
    await expect.poll(() => status(first.t, runId), POLL).toBe('waiting_approval');
    first.t.crash();
    const next = boot(first.t.clock.now() + 2 * DAY_MS);
    await next.client.vault.unlock({ passphrase: PASS });
    next.t.clock.advance(1);
    expect(row(next.t, 'select status, hold_reason from runs where id = ?', runId)).toEqual({
      status: 'held',
      hold_reason: 'approval-expired',
    });
    expect(row(next.t, 'select state from approvals where run_id = ?', runId)).toEqual({
      state: 'expired',
    });
  });

  it('rolls back Stop when cancelling the approval fails (L09 §4.1)', async () => {
    const { first, conversationId } = await setup();
    replies.push(toolCall('write_file', { path: 'a.txt', content: 'a' }));
    const runId = await send(first.client, conversationId, 'write it');
    await expect.poll(() => status(first.t, runId), POLL).toBe('waiting_approval');
    first.t.core.db.write((tx) =>
      tx.conn.exec(`create temp trigger reject_cleanup before update of state on approvals
        when new.state = 'cancelled' begin select raise(abort, 'rollback test'); end`),
    );
    await expect(first.client.runs.stop({ runId })).rejects.toBeDefined();
    expect(status(first.t, runId)).toBe('waiting_approval');
    expect(row(first.t, 'select state from approvals where run_id = ?', runId)).toEqual({
      state: 'pending',
    });
  });

  it('a stopped run leaves no pending approval behind (L09 §4.1: cancelled `run_stopped`)', async () => {
    const { first, conversationId } = await setup();
    replies.push(toolCall('write_file', { path: 'a.txt', content: 'a' }));
    const runId = await send(first.client, conversationId, 'write it');
    await expect.poll(() => status(first.t, runId), POLL).toBe('waiting_approval');
    await first.client.runs.stop({ runId });
    expect(
      row(first.t, 'select state, resolution_reason from approvals where run_id = ?', runId),
    ).toEqual({
      state: 'cancelled',
      resolution_reason: 'run_stopped',
    });
  });

  for (const later of [false, true]) {
    it(`adv-m3 r2 N5: a held(budget) run found at boot ${later ? 'on a later day returns and runs' : 'on the same day stays held'}`, async () => {
      const { first, conversationId } = await setup();
      replies.push(toolCall('write_file', { path: 'a.txt', content: 'a' }));
      const blocker = await send(first.client, conversationId, 'first');
      await expect.poll(() => status(first.t, blocker), POLL).toBe('waiting_approval');
      const runId = await send(first.client, conversationId, 'second');
      // Row 28a held it: an agent-day budget was spent.
      first.t.core.db.write((tx) =>
        tx.conn
          .prepare(
            "update runs set status = 'held', hold_reason = 'budget', held_since = ? where id = ?",
          )
          .run(first.t.clock.now(), runId),
      );
      await first.client.runs.stop({ runId: blocker });
      first.t.crash();
      // The Core was not running at midnight: no rollover timer saw it.
      const next = boot(first.t.clock.now() + (later ? DAY_MS : 60_000));
      await next.client.vault.unlock({ passphrase: PASS });
      next.t.clock.advance(1);
      if (later) {
        await expect
          .poll(() => {
            next.t.clock.advance(1_000);
            return status(next.t, runId);
          }, POLL)
          .toBe('completed');
      } else {
        next.t.clock.advance(10_000);
        expect(status(next.t, runId)).toBe('held');
      }
    });
  }

  it('adv-m3 engine #2: a native run waiting on a `limit` approval (no step) survives; `continue` after the restart drives it to the end', async () => {
    const { first, agentId, conversationId } = await setup('full-access');
    first.t.core.db.write((tx) =>
      tx.conn.prepare('update agents set max_steps_per_run = 5 where id = ?').run(agentId),
    );
    for (let n = 0; n < 5; n += 1) replies.push(toolCall('fixture_write', { note: `n${n}` }));
    const runId = await send(first.client, conversationId, 'write five notes');
    await expect.poll(() => status(first.t, runId), POLL).toBe('waiting_approval');
    const second = await reboot(first.t);
    expect(status(second.t, runId)).toBe('waiting_approval');
    const [limit] = (await second.client.approvals.list({ kind: 'limit' })).items;
    if (!limit) throw new Error('no limit approval');
    await second.client.approvals.answer({ approvalId: limit.id, answer: 'continue' });
    await expect.poll(() => status(second.t, runId), POLL).toBe('completed');
    expect(
      row(
        second.t,
        "select count(*) as n from approvals where run_id = ? and kind = 'limit'",
        runId,
      ),
    ).toEqual({ n: 1 });
  });

  it.each([
    { tool: 'ask_user', paused: false, classified: false },
    { tool: 'request_secret', paused: false, classified: false },
    { tool: 'ask_user', paused: true, classified: false },
    { tool: 'request_secret', paused: true, classified: false },
    { tool: 'request_secret', paused: false, classified: true },
  ])(
    'adv-m3 engine #4: a crash closes the native $tool input (paused=$paused, classified=$classified) and resume can re-ask',
    async ({ tool, paused, classified }) => {
      const table = tool === 'ask_user' ? 'agent_inputs' : 'secure_forms';
      const { first, conversationId } = await setup();
      replies.push(
        tool === 'request_secret'
          ? toolCall(tool, { name: 'Service', host: 'example.test', purpose: 'Connect' })
          : toolCall(tool, {
              title: 'Which colour?',
              fields: [{ id: 'colour', kind: 'text', label: 'Colour' }],
            }),
      );
      const runId = await send(first.client, conversationId, 'pick a colour');
      await expect.poll(() => status(first.t, runId), POLL).toBe('waiting_input');
      if (paused) {
        await first.client.runs.pause({ runId });
        expect(status(first.t, runId)).toBe('paused');
      }
      // A killed process writes nothing: the test Core's abandon aborts the tool's wait (and so
      // closes the input and the call); put back what the dead Core left on disk.
      const call = row(
        first.t,
        'select step_id, status from tool_calls where run_id = ?',
        runId,
      ) as {
        step_id: string;
        status: string;
      };
      first.t.crash();
      const own = openDb(join(data?.path ?? '', 'koda.db'), {
        clock: first.t.clock,
        logger: first.t.logger,
      });
      own.write((tx) => {
        tx.conn.prepare(`update ${table} set state = 'pending' where run_id = ?`).run(runId);
        tx.conn
          .prepare(
            `update messages set blocks = json_remove(blocks, '$[' || (select b.key from json_each(blocks) b
               where b.value->>'type' = 'form') || '].closedReason') where run_id = ? and author_kind = 'agent'`,
          )
          .run(runId);
        tx.conn
          .prepare('update tool_calls set status = ?, ended_at = null where step_id = ?')
          .run(call.status, call.step_id);
        tx.conn.prepare('update steps set status = ? where id = ?').run(call.status, call.step_id);
        // A second crash can follow the committed step classification but precede row 35.
        if (classified) {
          tx.conn
            .prepare(
              "update tool_calls set status = 'failed', error_code = 'run.interrupted' where step_id = ?",
            )
            .run(call.step_id);
          tx.conn.prepare("update steps set status = 'failed' where id = ?").run(call.step_id);
        }
      });
      own.close();
      const second = boot(first.t.clock.now() + 1_000);
      await second.client.vault.unlock({ passphrase: PASS });
      second.t.clock.advance(1);
      expect(call.status).toBe('running');
      expect(status(second.t, runId)).toBe(paused ? 'paused' : 'interrupted');
      expect(row(second.t, `select state from ${table} where run_id = ?`, runId)).toEqual({
        state: 'cancelled',
      });
      // The transcript says it too (L06 §5.11.1): no screen offers the dead question again.
      expect(
        row(
          second.t,
          `select b.value->>'closedReason' reason from messages m, json_each(m.blocks) b
            where m.run_id = ? and b.value->>'type' = 'form'`,
          runId,
        ),
      ).toEqual({ reason: 'cancelled' });
      expect(
        row(second.t, 'select status, error_code from tool_calls where tool_name = ?', tool),
      ).toEqual({ status: 'failed', error_code: 'run.interrupted' });
      await second.client.runs.resume({ runId: runId as never });
      second.t.clock.advance(1);
      await expect.poll(() => status(second.t, runId), POLL).toBe('completed');
    },
  );

  it.each(['queued', 'running', 'paused', 'cancelled', 'continue'] as const)(
    'L06 AC 64 / L09 AC 47 row 13a: a restart after external Retry when %s',
    async (state) => {
      const { first, conversationId } = await setup();
      replies.push(toolCall('write_file', { path: 'cli-retry.txt', content: 'x' }));
      const runId = await send(first.client, conversationId, 'write it');
      await expect.poll(() => status(first.t, runId), POLL).toBe('waiting_approval');
      first.t.core.db.write((tx) =>
        tx.conn.prepare("update runs set runtime = 'claude-cli' where id = ?").run(runId),
      );
      const [approval] = (await first.client.approvals.list({ state: 'pending' })).items;
      if (!approval || approval.kind !== 'tool' || !approval.expiresAt) {
        throw new Error('expected an expiring tool approval');
      }
      first.t.clock.advance(Date.parse(approval.expiresAt) - first.t.clock.now() + 1);
      const run = (t: Opened) => row(t, 'select status, hold_reason from runs where id = ?', runId);
      const expired = { status: 'held', hold_reason: 'approval-expired' };
      await expect.poll(() => run(first.t)).toEqual(expired);
      if (state === 'continue') {
        await first.client.approvals.continueWithout({ approvalId: approval.id });
      } else {
        await first.client.approvals.retry({ approvalId: approval.id });
      }
      expect(status(first.t, runId)).toBe('queued');
      if (state === 'paused') await first.client.guardrails.engageKillSwitch({});
      if (state === 'cancelled') await first.client.runs.stop({ runId });
      if (state === 'running') {
        first.t.core.db.write((tx) =>
          tx.conn.prepare("update runs set status = 'running' where id = ?").run(runId),
        );
      }

      // Do not advance the first Core's fake clock. The repeat has not yet been dispatched.
      const second = await reboot(first.t);
      if (state === 'paused') {
        expect(row(second.t, 'select status, resume_to from runs where id = ?', runId)).toEqual({
          status: 'paused',
          resume_to: 'held:approval-expired',
        });
      } else if (state === 'cancelled') {
        expect(status(second.t, runId)).toBe('cancelled');
      } else if (state === 'continue') {
        expect(run(second.t)).not.toEqual(expired);
      } else {
        expect(run(second.t)).toEqual(expired);
      }
      expect(row(second.t, 'select state from approvals where id = ?', approval.id)).toEqual({
        state: 'expired',
      });
    },
  );

  it('L06 AC 38: a claude-cli run waiting at boot is interrupted, its approval cancelled core_restart, with an inbox item', async () => {
    const { first, conversationId } = await setup();
    replies.push(toolCall('write_file', { path: 'cli.txt', content: 'x' }));
    const runId = await send(first.client, conversationId, 'write');
    await expect.poll(() => status(first.t, runId), POLL).toBe('waiting_approval');
    first.t.core.db.write((tx) =>
      tx.conn.prepare("update runs set runtime = 'claude-cli' where id = ?").run(runId),
    );
    const second = await reboot(first.t);
    expect(status(second.t, runId)).toBe('interrupted');
    expect(
      row(second.t, 'select state, resolution_reason from approvals where run_id = ?', runId),
    ).toEqual({ state: 'cancelled', resolution_reason: 'core_restart' });
    await expect
      .poll(
        () =>
          row(
            second.t,
            "select count(*) as n from inbox_items where run_id = ? and title_key = 'inbox.run_interrupted'",
            runId,
          )?.['n'],
      )
      .toBe(1);
  });

  it('L06 row 32, L01 §5.5: a graceful quit interrupts the run in flight; the next start resumes it', async () => {
    const { first, conversationId } = await setup();
    replies.push(stalled('Quitting'));
    const runId = await send(first.client, conversationId);
    await midStream(first.t, runId);
    await first.t.core.drain('quit', 15_000);
    const second = boot(first.t.clock.now() + 1_000);
    await second.client.vault.unlock({ passphrase: PASS });
    second.t.clock.advance(1);
    expect(second.t.core.boot.previousShutdown).toBe('clean');
    await expect.poll(() => status(second.t, runId), POLL).toBe('completed');
    expect(row(second.t, 'select recovery_count from runs where id = ?', runId)).toEqual({
      recovery_count: 0,
    });
  });

  it('adv-m3 engine #19: during the drain the scheduler dispatches nothing (no started/interrupted pairs)', async () => {
    const { first, conversationId, model } = await setup();
    await first.client.settings.set({ key: 'runs.globalLimit', value: 1 });
    replies.push(stalled('Busy'));
    const busy = await send(first.client, conversationId);
    await midStream(first.t, busy);
    const otherAgent = (
      await first.client.agents.create({ form: { ...form(model), name: 'Wren' } })
    ).value;
    const other = (
      await first.client.conversations.create({ kind: 'dm', agentIds: [otherAgent.id] })
    ).value;
    const waiting = await send(first.client, other.id);
    expect(row(first.t, 'select status, hold_reason from runs where id = ?', waiting)).toEqual({
      status: 'held',
      hold_reason: 'task-limit',
    });
    // The scheduler's poke is a 0 ms timer on the fake clock: let every one fire during the drain.
    let drained = false;
    const draining = first.t.core.drain('quit', 15_000).then(() => {
      drained = true;
    });
    await expect
      .poll(() => {
        if (!drained) first.t.clock.advance(0);
        return drained;
      }, POLL)
      .toBe(true);
    await draining;
    // Read what the drained Core left (before the next Core's first scheduler pass).
    const second = boot(first.t.clock.now() + 1_000);
    // The busy run was interrupted (row 32; this boot's step 7 may already have re-queued it).
    expect(
      row(
        second.t,
        "select count(*) as n from events where name = 'run.interrupted' and entity_id = ?",
        busy,
      ),
    ).toEqual({ n: 1 });
    expect(status(second.t, waiting)).toBe('held');
    expect(
      row(
        second.t,
        "select count(*) as n from events where name = 'run.started' and entity_id = ?",
        waiting,
      ),
    ).toEqual({ n: 0 });
  });

  it('L06 AC 39, L08 AC 21: a graceful quit with a send call open leaves it unknown, not cancelled, and the run is not auto-resumed', async () => {
    const { first, conversationId } = await setup();
    replies.push(stalled('Sending on quit'));
    const runId = await send(first.client, conversationId);
    await midStream(first.t, runId);
    const sent = startedCall(first.t, runId, ['send'], true);
    first.t.core.markReady();
    await first.t.core.drain('quit', 15_000);
    const second = boot(first.t.clock.now() + 1_000);
    await second.client.vault.unlock({ passphrase: PASS });
    second.t.clock.advance(1);
    expect(second.t.core.boot).toMatchObject({
      previousShutdown: 'clean',
      previousBootStable: true,
    });
    expect(row(second.t, 'select status from tool_calls where step_id = ?', sent)).toEqual({
      status: 'unknown',
    });
    expect(row(second.t, 'select status, recovery_count from runs where id = ?', runId)).toEqual({
      status: 'interrupted',
      recovery_count: 0,
    });
    const [approval] = (await second.client.approvals.list({ kind: 'outcome_unknown' })).items;
    expect(approval).toBeDefined();
    if (!approval) return;
    await second.client.approvals.answer({ approvalId: approval.id, answer: 'happened' });
    expect(
      row(second.t, 'select status, resolution from tool_calls where step_id = ?', sent),
    ).toEqual({ status: 'done', resolution: 'happened' });
  });

  it('L06 AC 40: after the first crash the run resumes on its own; after the second it stays interrupted, also at the next boot', async () => {
    const { first, conversationId } = await setup();
    replies.push(stalled('First try'));
    const runId = await send(first.client, conversationId);
    await midStream(first.t, runId);
    replies.push(stalled('Second try'));
    const second = await reboot(first.t, { stable: true });
    // Auto-resumed (recovery_count 1) and mid-stream again when the Core dies a second time.
    await midStream(second.t, runId);
    const third = await reboot(second.t, { stable: true });
    expect(row(third.t, 'select status, recovery_count from runs where id = ?', runId)).toEqual({
      status: 'interrupted',
      recovery_count: 2,
    });
    await expect
      .poll(
        () =>
          row(
            third.t,
            "select count(*) as n from inbox_items where run_id = ? and title_key = 'inbox.run_interrupted'",
            runId,
          )?.['n'],
      )
      .toBeGreaterThan(0);
    const fourth = await reboot(third.t, { stable: true });
    expect(status(fourth.t, runId)).toBe('interrupted');
  });

  it('L08 AC 21 / N7: a mismatched digest after a crash never offers a modified replay', async () => {
    const { first, conversationId } = await setup();
    replies.push(stalled('Sending'));
    const runId = await send(first.client, conversationId);
    await midStream(first.t, runId);
    const stepId = startedCall(first.t, runId, ['send'], true);
    first.t.core.db.conn
      .prepare('update tool_calls set args_digest=? where step_id=?')
      .run('0'.repeat(64), stepId);
    const second = await reboot(first.t);
    const [approval] = (await second.client.approvals.list({ kind: 'outcome_unknown' })).items;
    expect(approval?.options).toEqual(['happened', 'skip']);
    expect(status(second.t, runId)).toBe('interrupted');
  });

  it('L06 AC 41: an unknown call executed by a runtime offers happened and skip only; run_again is refused', async () => {
    const { first, conversationId } = await setup();
    replies.push(stalled('Runtime call'));
    const runId = await send(first.client, conversationId);
    await midStream(first.t, runId);
    startedCall(first.t, runId, ['send'], true, 'runtime');
    const second = await reboot(first.t);
    const [approval] = (await second.client.approvals.list({ kind: 'outcome_unknown' })).items;
    expect(approval?.options).toEqual(['happened', 'skip']);
    if (!approval) return;
    await expect(
      second.client.approvals.answer({ approvalId: approval.id, answer: 'run_again' }),
    ).rejects.toMatchObject({ code: 'approval.invalid_answer' });
  });

  it("L06 AC 51: an unattended run's outcome_unknown approval expires and the call stays unknown; continueWithout is refused, retry raises a new one; an attended one never expires", async () => {
    const { first, conversationId } = await setup();
    replies.push(stalled('Unattended'));
    const runId = await send(first.client, conversationId);
    await midStream(first.t, runId);
    const stepId = startedCall(first.t, runId, ['send'], true);
    first.t.core.db.write((tx) =>
      tx.conn.prepare('update runs set unattended = 1 where id = ?').run(runId),
    );
    const second = await reboot(first.t);
    const [approval] = (await second.client.approvals.list({ kind: 'outcome_unknown' })).items;
    expect(approval?.expiresAt).not.toBeNull();
    if (!approval) return;
    second.t.clock.advance(31 * 60_000);
    await expect
      .poll(async () => (await second.client.approvals.get({ approvalId: approval.id })).state)
      .toBe('expired');
    expect(row(second.t, 'select status from tool_calls where step_id = ?', stepId)).toEqual({
      status: 'unknown',
    });
    // Row 12c: an interrupted run is not moved by the expiry.
    expect(status(second.t, runId)).toBe('interrupted');
    await expect(
      second.client.approvals.continueWithout({ approvalId: approval.id }),
    ).rejects.toMatchObject({ code: 'approval.not_continuable' });
    await second.client.approvals.retry({ approvalId: approval.id });
    const pending = (await second.client.approvals.list({ kind: 'outcome_unknown' })).items;
    expect(pending.map((a) => a.stepId)).toEqual([stepId]);
    expect(status(second.t, runId)).toBe('interrupted');
  });

  it.skipIf(process.platform !== 'linux')(
    'L06 AC 19: orphans of the dead Core are gone after boot; a live pid whose start time differs is not signalled',
    async () => {
      const { first } = await setup();
      // The dead Core's spawner, on its own connection: its exit handlers outlive the Core.
      const own = openDb(join(data?.path ?? '', 'koda.db'), {
        clock: first.t.clock,
        logger: first.t.logger,
      });
      const procs = createProcesses({
        db: own,
        clock: first.t.clock,
        ids: first.t.ids,
        logger: first.t.logger,
        bootId: first.t.core.boot.bootId,
        envPolicy: { isAllowedName: (name) => name === 'PATH' },
      });
      const sleeper = () =>
        procs.spawner.spawn({
          owner: 'tool',
          runId: null,
          stepId: null,
          command: '/bin/sh',
          args: ['-c', 'sleep 30'],
          cwd: home?.path ?? '.',
          env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin' },
          sandboxed: false,
        });
      const orphan = await sleeper();
      const reused = await sleeper();
      // `reused` stands for a pid the OS gave to another process: its recorded start time differs.
      own.write((tx) =>
        tx.conn
          .prepare('update processes set proc_start_time = proc_start_time + 1 where id = ?')
          .run(reused.processId),
      );
      let gone = false;
      void orphan.exited.then(() => (gone = true));
      try {
        const second = await reboot(first.t);
        const ended = (id: string) =>
          row(second.t, 'select ended_at from processes where id = ?', id)?.['ended_at'];
        await expect
          .poll(() => {
            second.t.clock.advance(50);
            return ended(orphan.processId) !== null && ended(reused.processId) !== null;
          })
          .toBe(true);
        await expect.poll(() => gone).toBe(true);
        expect(() => process.kill(reused.pid, 0)).not.toThrow();
      } finally {
        process.kill(-reused.pid, 'SIGKILL');
        await reused.exited;
        own.close();
      }
    },
  );

  it('system.v1.listRuns and stopRuns serve the run table', async () => {
    const { first, conversationId } = await setup();
    replies.push(stalled('Listing'));
    const runId = await send(first.client, conversationId);
    await midStream(first.t, runId);
    const listed = await first.client.system.v1.listRuns({ states: ['running'] });
    expect(listed.items.map((i) => i.runId)).toEqual([runId]);
    expect(await first.client.system.v1.stopRuns({})).toEqual({ stopped: 1 });
    expect(status(first.t, runId)).toBe('cancelled');
  });
});
