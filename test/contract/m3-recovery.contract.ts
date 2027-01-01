import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { z } from 'zod';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { AgentInputIdSchema } from '@koda/contracts/rpc/tools';
import { resolveExpired } from './m3-expired-approval';
import {
  defaultRoutes,
  startFakeProviderServer,
  type FakeProviderServer,
  type FakeReply,
  type FakeRoute,
} from '../fake-provider-http';
import { headlessScenario, type HeadlessScenario } from './headless-scenario';
import { CORE_CLI, agentForm, toolCall, type RealCore } from './real-core';
import { connectFakeModel } from './seed';
import { LEGS, REAL_CORE_LEG, type ContractBackend } from './transport';

/**
 * Package V (L06 §6.1, L01 §3.3, L28 §5.5). Shape cases of the frozen `system.v1.listRuns` /
 * `stopRuns` on both legs, and the
 * headless crash scenarios S2 and S2a against a real `koda-core` test build: the Core is killed
 * at a named fault point (`KODA_FAULTS`, test builds only) during a tool call, restarted on the
 * same data dir, and recovered before it serves anything.
 */

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`system.v1 runs on the ${leg.name} Core (L01 §3.3)`, () => {
    let backend: ContractBackend | undefined;
    const ready = (): ContractBackend => {
      if (!backend) throw new Error(`the ${leg.name} backend did not start`);
      return backend;
    };
    beforeAll(async () => {
      backend = await leg.factory('empty');
    }, 60_000);
    afterAll(async () => {
      await backend?.close();
      backend = undefined;
    });

    it('listRuns answers the frozen shape; an empty Core lists nothing', async () => {
      expect(await ready().client.system.v1.listRuns({})).toEqual({ items: [] });
      expect(await ready().client.system.v1.listRuns({ states: ['running', 'waiting'] })).toEqual({
        items: [],
      });
    });

    it('stopRuns with nothing to stop stops nothing', async () => {
      expect(await ready().client.system.v1.stopRuns({ runIds: ['run_absent'] })).toEqual({
        stopped: 0,
      });
      expect(await ready().client.system.v1.stopRuns({})).toEqual({ stopped: 0 });
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Headless crash scenarios (L28 §5.5 S2, S2a): a real Core killed and restarted.

/** The dead Core's previous start counts as stable (as if it had run 60 s, L01 §5.2 step 12). */
function markStable(dataDir: string, expired?: string): void {
  const db = new Database(join(dataDir, 'koda.db'));
  try {
    db.prepare("update kernel_meta set value = 'true' where key = 'boot.stable'").run();
    // Model a missed deadline while this isolated Core was down. Recovery must expire the
    // approval itself and hold the run before another model call can start.
    if (expired)
      expect(
        db
          .prepare("update approvals set expires_at = requested_at where id=? and state='pending'")
          .run(expired).changes,
      ).toBe(1);
  } finally {
    db.close();
  }
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) return filesUnder(path);
    return stat.isFile() ? [path] : [];
  });
}

function toolResults(body: string | undefined) {
  if (!body) throw new Error('expected a chat request');
  const message = z.object({
    role: z.string(),
    tool_call_id: z.string().optional(),
    content: z.unknown(),
  });
  const { messages } = z.object({ messages: z.array(message) }).parse(JSON.parse(body));
  return messages.filter((m) => m.role === 'tool');
}

function checkFormJournal(dataDir: string, runId: string, first: string, requestId: string) {
  const db = new Database(join(dataDir, 'koda.db'), { readonly: true, fileMustExist: true });
  try {
    const states = db
      .prepare(
        `select i.id, i.state, c.status, c.error_code from agent_inputs i
         join tool_calls c on c.step_id = i.step_id join steps s on s.id = i.step_id
        where i.run_id = ? order by s.ord`,
      )
      .all(runId);
    expect(states).toEqual([
      { id: first, state: 'cancelled', status: 'failed', error_code: 'run.interrupted' },
      { id: requestId, state: 'answered', status: 'done', error_code: null },
    ]);
    const answered = db
      .prepare(
        `select json_extract(payload, '$.requestId') from session_events
        where run_id = ? and type = 'input.answered'`,
      )
      .pluck()
      .all(runId);
    expect(answered).toEqual([requestId]);
  } finally {
    db.close();
  }
}

// Each case starts two Cores and waits up to 15 s for a run: more than the 5 s of a test.
vi.setConfig({ testTimeout: 90_000 });

describe.skipIf(!REAL_CORE_LEG)('crash scenarios on a real koda-core (L28 §5.5)', () => {
  const replies: FakeReply[] = [];
  const scripted: FakeRoute = (r) =>
    r.method === 'POST' && r.path.endsWith('/chat/completions') ? replies.shift() : undefined;
  let provider: FakeProviderServer;
  let scenario: HeadlessScenario;
  let dirs: { dataDir: string; home: string };

  beforeAll(async () => {
    if (!existsSync(CORE_CLI)) throw new Error(`${CORE_CLI} missing: run pnpm test:contract:real`);
    provider = await startFakeProviderServer([scripted, ...defaultRoutes]);
  });
  afterAll(() => provider.close());
  afterEach(async () => {
    replies.length = 0;
    await scenario?.close();
  });

  async function firstCore(faults: string, mode: 'ask' | 'auto-edit') {
    scenario = await headlessScenario(provider);
    dirs = scenario.dirs;
    const core = await scenario.start(faults);
    const model = await connectFakeModel(core.client, provider.url);
    const agent = (await core.client.agents.create({ form: agentForm(model, mode) })).value;
    const dm = (await core.client.conversations.create({ kind: 'dm', agentIds: [agent.id] })).value;
    return { core, conversationId: dm.id };
  }

  async function restart(
    dead: RealCore,
    trigger: 'fault' | 'test.crash' = 'fault',
    expired?: string,
  ) {
    if (trigger === 'test.crash') {
      expect((await dead.client.test.crash({ process: 'core' })).value).toEqual({ ok: true });
    }
    const code = await dead.exited;
    if (trigger === 'fault') expect(code).toBe(137);
    else if (process.platform === 'win32') {
      // Windows reports process termination with an exit code instead of a Unix signal.
      expect(code).toEqual(expect.any(Number));
      expect(code).not.toBe(0);
    } else expect(dead.child.signalCode).toBe('SIGKILL');
    const lock = () =>
      JSON.parse(readFileSync(join(dirs.dataDir, 'koda.lock.json'), 'utf8')) as unknown;
    expect(lock()).toMatchObject({ pid: dead.child.pid, devAttach: true });
    expect(existsSync(join(dirs.dataDir, 'dev-attach.token'))).toBe(true);
    // Recovery may replace crash artefacts or checkpoint a WAL before final teardown.
    await scenario.verify();
    markStable(dirs.dataDir, expired);
    const core = await scenario.start();
    expect(lock()).toMatchObject({ pid: core.child.pid, devAttach: true });
    return core;
  }

  const send = async (client: KodaClient, conversationId: string, text: string) =>
    (
      await client.sessions.send({
        conversationId: conversationId as never,
        text,
        uploadIds: [],
        delivery: 'queue',
      })
    ).value.runId;

  /** Allows each tool approval the run raises until the Core dies at its fault point. */
  async function untilKilled(core: RealCore): Promise<void> {
    let dead = false;
    void core.exited.then(() => (dead = true));
    const deadline = Date.now() + 30_000;
    while (!dead && Date.now() < deadline) {
      const pending = await core.client.approvals
        .list({ kind: 'tool' })
        .then((p) => p.items)
        .catch(() => []);
      for (const a of pending) {
        await core.client.approvals
          .answer({ approvalId: a.id, answer: 'allow-once' })
          .catch(() => undefined);
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(dead).toBe(true);
  }

  const stateOf = async (client: KodaClient, runId: string) =>
    (await client.runs.get({ id: runId as never })).state;

  it.each(['retry', 'continueWithout'] as const)(
    'L09 AC 16: %s after a deadline passed while offline',
    async (action) => {
      const { core, conversationId } = await firstCore('', 'ask');
      replies.push(toolCall('write_file', { path: 'waiting.txt', content: 'only after approval' }));
      const runId = await send(core.client, conversationId, 'write waiting.txt');
      await expect
        .poll(() => stateOf(core.client, runId), { timeout: 15_000 })
        .toBe('waiting_approval');
      const [approval] = (await core.client.approvals.list({ kind: 'tool' })).items;
      if (!approval?.expiresAt) throw new Error('expected a pending tool approval');
      const second = await restart(core, 'test.crash', approval.id);
      const files = () => filesUnder(dirs.home).filter((file) => file.endsWith('waiting.txt'));
      expect(files()).toEqual([]);
      const check = await resolveExpired(second.client, approval, action);
      await expect.poll(() => stateOf(second.client, runId), { timeout: 15_000 }).toBe('completed');
      await check();
      expect(files()).toHaveLength(action === 'retry' ? 1 : 0);
    },
  );

  it('L06 §6.1: a crash in waiting_input invalidates the old form and delivers a fresh answer once after resume', async () => {
    const { core, conversationId } = await firstCore('', 'ask');
    await core.client.settings.set({ key: 'runs.autoResume', value: 'off' });
    const from = provider.requests.length;
    const chats = () =>
      provider.requests
        .slice(from)
        .filter(
          (r) =>
            r.method === 'POST' &&
            r.path.endsWith('/chat/completions') &&
            r.body.includes('"tools"'),
        );
    const question = {
      title: 'Which city?',
      fields: [{ id: 'city', kind: 'text', label: 'City', required: true }],
    };
    replies.push(toolCall('ask_user', question, 'call_first'));
    const runId = await send(core.client, conversationId, 'Ask me where to meet.');
    const waitForForm = async (client: KodaClient, previous?: string) => {
      await expect.poll(() => stateOf(client, runId), { timeout: 15_000 }).toBe('waiting_input');
      const { items } = await client.messages.list({ conversationId });
      const forms = items
        .flatMap((item) => item.blocks)
        .filter((b) => b.type === 'form')
        .filter((b) => b.id !== previous);
      expect(forms).toHaveLength(1);
      return AgentInputIdSchema.parse(forms[0]?.id);
    };
    const first = await waitForForm(core.client);
    const { client } = await restart(core, 'test.crash');
    expect(await stateOf(client, runId)).toBe('interrupted');
    expect(chats()).toHaveLength(1);

    replies.push(toolCall('ask_user', question, 'call_fresh'));
    await client.runs.resume({ runId });
    const requestId = await waitForForm(client, first);
    await expect(
      client.toolInputs.answer({ requestId: first, values: { city: 'ObsoleteCity' } }),
    ).rejects.toMatchObject({ code: 'tool.input_not_pending' });
    expect(await stateOf(client, runId)).toBe('waiting_input');
    await client.toolInputs.answer({ requestId, values: { city: 'FreshCity' } });
    await expect(
      client.toolInputs.answer({ requestId, values: { city: 'DuplicateCity' } }),
    ).rejects.toMatchObject({ code: 'tool.input_already_answered' });
    await expect.poll(() => stateOf(client, runId), { timeout: 15_000 }).toBe('completed');

    const requests = chats().map((request) => request.body);
    expect(requests).toHaveLength(3);
    const wire = requests.join('');
    expect(wire).not.toMatch(/ObsoleteCity|DuplicateCity/);
    expect(wire.match(/FreshCity/g)).toHaveLength(1);
    const interrupted = { tool_call_id: 'call_first', content: 'the tool failed without a result' };
    expect(toolResults(requests[1])).toMatchObject([interrupted]);
    expect(toolResults(requests[2])).toMatchObject([
      interrupted,
      { tool_call_id: 'call_fresh', content: expect.stringContaining('FreshCity') },
    ]);
    checkFormJournal(dirs.dataDir, runId, first, requestId);
  });

  it('L28 AC 18, S2a: a kill during write_file fails the call run.interrupted, raises no approval, re-queues the run once', async () => {
    const { core, conversationId } = await firstCore('tool.afterStarted:exit', 'auto-edit');
    expect((await core.client.settings.all({})).workspace['runs.autoResume']).toBe('safe');
    replies.push(toolCall('write_file', { path: 's2a.txt', content: 'cut' }));
    const runId = await send(core.client, conversationId, 'write s2a.txt');
    await untilKilled(core);
    const second = await restart(core);
    await expect.poll(() => stateOf(second.client, runId), { timeout: 20_000 }).toBe('completed');
    expect((await second.client.approvals.list({ kind: 'outcome_unknown' })).items).toEqual([]);
    const db = new Database(join(dirs.dataDir, 'koda.db'), { readonly: true });
    try {
      expect(
        db
          .prepare("select status, error_code from tool_calls where tool_name = 'write_file'")
          .get(),
      ).toEqual({ status: 'failed', error_code: 'run.interrupted' });
      expect(db.prepare('select recovery_count from runs where id = ?').pluck().get(runId)).toBe(1);
      const requeued = db
        .prepare(
          `select count(*) from session_events where run_id = ? and type = 'run.state_changed'
             and payload like '%"from":"interrupted","to":"queued"%'`,
        )
        .pluck()
        .get(runId);
      expect(requeued).toBe(1);
    } finally {
      db.close();
    }
  });

  it('L28 AC 7, S2: a kill during a shell call leaves it unknown; resume is refused; skip runs nothing twice and the run resumes', async (ctx) => {
    const { core, conversationId } = await firstCore('tool.beforeFinished:exit', 'auto-edit');
    const state = await core.client.guardrails.state({});
    if (!state.sandbox.some((s) => s.target === 'local' && s.status === 'active')) {
      ctx.skip(); // `execute` needs the sandbox (L09 §5.10); this machine has none.
    }
    replies.push(toolCall('shell', { command: 'echo ran >> s2-counter.txt' }));
    const runId = await send(core.client, conversationId, 'count once');
    await untilKilled(core);
    const second = await restart(core);
    expect(await stateOf(second.client, runId)).toBe('interrupted');
    const [unknown] = (await second.client.approvals.list({ kind: 'outcome_unknown' })).items;
    expect(unknown?.options).toEqual(['happened', 'run_again', 'skip']);
    await expect(second.client.runs.resume({ runId: runId as never })).rejects.toMatchObject({
      code: 'run.outcome_unknown',
    });
    if (!unknown) return;
    await second.client.approvals.answer({ approvalId: unknown.id, answer: 'skip' });
    await second.client.runs.resume({ runId: runId as never });
    await expect.poll(() => stateOf(second.client, runId), { timeout: 20_000 }).toBe('completed');
    const counters = filesUnder(dirs.home).filter((f) => f.endsWith('s2-counter.txt'));
    expect(counters).toHaveLength(1);
    for (const file of counters) expect(readFileSync(file, 'utf8')).toBe('ran\n');
    const db = new Database(join(dirs.dataDir, 'koda.db'), { readonly: true });
    try {
      expect(
        db.prepare("select count(*) from session_events where type = 'tool.started'").pluck().get(),
      ).toBe(1);
    } finally {
      db.close();
    }
  });
});
