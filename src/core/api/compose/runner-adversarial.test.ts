import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { committed, terminalRun } from './testing-run';
import * as safety from './guardrails-safety';
import type { CreationForm } from '@koda/contracts/entities/agent';
import type { PermissionMode } from '@koda/contracts/entities/common';
import type { KodaClient } from '@koda/contracts/rpc';
import type { FakeScriptInput } from '../../../../test/fake-model';
import {
  defaultRoutes,
  startFakeProviderServer,
  type FakeProviderServer,
  type FakeRoute,
} from '../../../../test/fake-provider-http';
import { tempDir } from '../../kernel/testing';
import {
  connectFakeOllama,
  createInProcessClient,
  fakeHostBridge,
  fakeOsUser,
  openTestCore,
  testKeyWrapper,
} from '../testing';

/**
 * Findings of the M3 engine adversarial review (docs/plan/adversarial-m3-code-engine.md) on a
 * composed Core: the approval, steer, pause and limit paths through the real owners (A's approvals,
 * S's transitions, the run driver and its wrapper), never through fake ports.
 */

const PASS = 'runner adversarial pass phrase';
const DAY = 24 * 60 * 60_000;

let server: FakeProviderServer;
/** While set, the provider's model list resets the connection (the `offline` probe fails). */
let providerDown = false;
const downRoute: FakeRoute = (r) =>
  providerDown && r.method === 'GET' ? { reset: true } : undefined;
beforeAll(async () => {
  server = await startFakeProviderServer([downRoute, ...defaultRoutes]);
});
afterAll(() => server.close());

/** One composed Core per file (the sandbox library is a process singleton, see runner-tools). */
let shared:
  | {
      t: ReturnType<typeof openTestCore>;
      home: ReturnType<typeof tempDir>;
      loop: safety.SafetyArea['limits']['loop'];
      client: KodaClient;
      model: { providerId: string; modelId: string };
    }
  | undefined;
afterAll(() => {
  shared?.t.close();
  shared?.home.cleanup();
});

let agents = 0;
function form(model: { providerId: string; modelId: string }, mode: PermissionMode): CreationForm {
  agents += 1;
  return {
    templateId: null,
    name: `Vex ${agents.toString()}`,
    role: 'Engineer',
    description: '',
    mascot: { seed: 'vex', shape: 'circle', hue: 'moss', accessory: 'none' },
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

interface Harness {
  client: KodaClient;
  core: ReturnType<typeof openTestCore>['core'];
  clock: ReturnType<typeof openTestCore>['clock'];
  dm: { id: string };
  agent: { id: string };
  outputDir: string;
  send(text: string, delivery?: 'queue' | 'steer'): Promise<string>;
  status(runId: string): string | undefined;
  pending(): Promise<{ id: string; kind: string; runId: string | null }[]>;
  calls(): Promise<Record<string, unknown>[]>;
}

async function core() {
  if (shared) return shared;
  const home = tempDir('koda-runner-adv-home-');
  const safetyBuilder = vi.spyOn(safety, 'buildSafety');
  const t = openTestCore({}, undefined, {
    ports: {
      hostBridge: fakeHostBridge({ 'vault.anchorRead': () => ({ unsupported: true }) }),
      keyWrapper: testKeyWrapper(),
      osUser: fakeOsUser({ homeDir: home.path }),
      network: { testProviderBase: server.url },
    },
  });
  const loop = safetyBuilder.mock.results[0]?.value?.limits.loop;
  safetyBuilder.mockRestore();
  if (!loop) throw new Error('The production loop was not built');
  const client = createInProcessClient(t.core);
  await client.vault.setup({ method: 'passphrase', passphrase: PASS });
  const model = await connectFakeOllama(client, server.url);
  shared = { t, home, client, model, loop };
  return shared;
}

async function open(script: FakeScriptInput, mode: PermissionMode = 'ask'): Promise<Harness> {
  const { t, client, model } = await core();
  await client.test.fakeModel.load({ connectionId: model.providerId, script });
  const agent = (await client.agents.create({ form: form(model, mode) })).value;
  const dm = (await client.conversations.create({ kind: 'dm', agentIds: [agent.id] })).value;
  const c = t.core;
  const outputDir = c.db.conn
    .prepare('select output_dir from agents where id = ?')
    .pluck()
    .get(agent.id) as string;
  return {
    client,
    core: c,
    clock: t.clock,
    dm,
    agent,
    outputDir,
    async send(text, delivery = 'queue') {
      const sent = await client.sessions.send({
        conversationId: dm.id,
        text,
        uploadIds: [],
        delivery,
      });
      return sent.value.runId;
    },
    status: (runId) =>
      c.db.conn.prepare('select status from runs where id = ?').pluck().get(runId) as
        string | undefined,
    async pending() {
      const page = await client.approvals.list({ state: 'pending' });
      return page.items
        .filter((a) => a.conversationId === dm.id)
        .map((a) => ({ id: a.id, kind: a.kind, runId: a.runId ?? null }));
    },
    calls: async () =>
      (await client.test.fakeModel.calls({ connectionId: model.providerId })).calls,
  };
}

const POLL = { timeout: 10_000 };

const turn = (
  stream: FakeScriptInput['turns'][number]['stream'],
  when?: Record<string, string>,
) => ({
  ...(when ? { when } : {}),
  stream,
  usage: { input: 100, output: 10 },
});
const call = (name: string, args: Record<string, unknown>) => ({ toolCall: { name, args } });

function approvalRow(h: Harness, id: string) {
  return h.core.db.conn
    .prepare('select state, answer, resolution_reason, kind from approvals where id = ?')
    .get(id) as {
    state: string;
    answer: string | null;
    resolution_reason: string | null;
    kind: string;
  };
}

function callRows(h: Harness, runId: string, tool: string) {
  return h.core.db.conn
    .prepare(
      `select c.step_id, c.status, c.error_code from tool_calls c join steps s on s.id = c.step_id
        where c.run_id = ? and c.tool_name = ? order by s.ord`,
    )
    .all(runId, tool) as { step_id: string; status: string; error_code: string | null }[];
}

function agentText(h: Harness, runId: string): string {
  return (
    (h.core.db.conn
      .prepare(
        "select group_concat(text, '') from messages where run_id = ? and author_kind = 'agent'",
      )
      .pluck()
      .get(runId) as string | null) ?? ''
  );
}

/** The scheduler's poke is a 0 ms timer on the fake clock: let it fire, then read the status. */
function tick(h: Harness, runId: string) {
  h.clock.advance(0);
  return h.status(runId);
}

async function firstPending(h: Harness, kind?: string) {
  await expect
    .poll(async () => (await h.pending()).filter((a) => !kind || a.kind === kind).length, POLL)
    .toBeGreaterThan(0);
  const found = (await h.pending()).find((a) => !kind || a.kind === kind);
  if (!found) throw new Error('no pending approval');
  return found;
}

const writeScript = (path: string, done: string): FakeScriptInput => ({
  turns: [
    turn([call('write_file', { path, content: '# x\n' })]),
    turn([{ text: done }], { toolResultFor: 'write_file' }),
  ],
});

describe('L09 transactional checks on the composed runner', () => {
  it.each([
    ['full-access', 'allowed.md', 'allow'],
    ['ask', 'ask.md', 'ask'],
    ['full-access', '.git/blocked', 'deny'],
  ] as const)('L09 AC 33: %s on %s records one %s decision', async (mode, path, decision) => {
    const h = await open(writeScript(path, 'Done.'), mode);
    const runId = await h.send('write this file');
    await expect.poll(() => tick(h, runId), POLL).toMatch(/^(waiting_approval|completed)$/);
    const { items } = await h.client.guardrails.audit({ runId });
    const row = h.core.db.conn
      .prepare('select step_id, args_digest, approval_id from tool_calls where run_id = ?')
      .get(runId) as {
      step_id: string;
      args_digest: string;
      approval_id: string | null;
    };
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      agentId: h.agent.id,
      runId,
      stepId: row.step_id,
      decision,
      principal: 'local-desktop',
      toolName: 'write_file',
      approvalId: row.approval_id,
      unattended: false,
    });
    expect(
      h.core.db.conn
        .prepare('select args_digest from guardrail_decisions where step_id = ?')
        .pluck()
        .get(row.step_id),
    ).toBe(row.args_digest);
    if (decision === 'ask') {
      const approval = await firstPending(h, 'tool');
      await h.client.approvals.answer({ approvalId: approval.id, answer: 'allow-once' });
      await expect.poll(() => tick(h, runId), POLL).toBe('completed');
      expect((await h.client.guardrails.audit({ runId })).items).toEqual(items);
    }
  });

  it('L09 AC 33: an audit insertion failure rolls back the call before it can run', async () => {
    const h = await open(writeScript('atomic.md', 'Done.'), 'full-access');
    const db = h.core.db.conn;
    db.exec(`CREATE TEMP TRIGGER fail_audit BEFORE INSERT ON guardrail_decisions
             BEGIN SELECT RAISE(ABORT, 'injected audit failure'); END`);
    try {
      const runId = await h.send('write this file');
      await expect.poll(() => tick(h, runId), POLL).toMatch(/^(failed|completed)$/);
      expect(existsSync(join(h.outputDir, 'atomic.md'))).toBe(false);
      expect(callRows(h, runId, 'write_file')).toHaveLength(0);
      expect(h.status(runId)).toBe('failed');
    } finally {
      db.exec('DROP TRIGGER fail_audit');
    }
  });

  it('N16: losing the loop counters before a tool decision refuses the call', async () => {
    const h = await open(writeScript('ungated.md', 'Done.'), 'full-access');
    const { loop } = await core();
    const before = loop.beforeToolCall;
    const hook = vi
      .spyOn(loop, 'beforeToolCall')
      .mockImplementationOnce((_, input) => before('missing-run', input));
    try {
      const runId = await h.send('write this file');
      await expect.poll(() => tick(h, runId), POLL).toMatch(/^(failed|completed)$/);
      expect(hook).toHaveBeenCalledOnce();
      expect(existsSync(join(h.outputDir, 'ungated.md'))).toBe(false);
      expect(h.status(runId)).toBe('failed');
    } finally {
      hook.mockRestore();
    }
  });
});

describe(
  'adv-m3 engine #1: Retry and Continue without on a composed Core (L06 rows 13, 14)',
  {
    timeout: 30_000,
  },
  () => {
    it('L09 AC 33 / L06 row 14: continue-without on an expired tool approval queues the run with the denial', async () => {
      const h = await open(writeScript('cw.md', 'Understood, not written.'), 'ask');
      const runId = await h.send('write cw.md');
      const approval = await firstPending(h, 'tool');
      h.clock.advance(DAY + 1_000);
      await expect.poll(() => approvalRow(h, approval.id).state, POLL).toBe('expired');
      await expect.poll(() => h.status(runId), POLL).toBe('held');
      await h.client.approvals.continueWithout({ approvalId: approval.id });
      expect(h.status(runId)).toBe('queued');
      await expect.poll(() => tick(h, runId), POLL).toBe('completed');
      expect(existsSync(join(h.outputDir, 'cw.md'))).toBe(false);
      expect(agentText(h, runId)).toContain('Understood, not written.');
    });

    it('L06 row 13: a Retry that asks again leaves the run waiting (no model call); allow runs the call once', async () => {
      const h = await open(writeScript('retry.md', 'Written after retry.'), 'ask');
      const runId = await h.send('write retry.md');
      const approval = await firstPending(h, 'tool');
      h.clock.advance(DAY + 1_000);
      await expect.poll(() => h.status(runId), POLL).toBe('held');
      const callsBefore = (await h.calls()).length;
      const retried = await h.client.approvals.retry({ approvalId: approval.id });
      const fresh = retried.value as { id?: string };
      expect(fresh.id).toBeDefined();
      expect(h.status(runId)).toBe('waiting_approval');
      // Nothing dispatched the run while the new card is pending.
      for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r));
      h.clock.advance(0);
      expect(h.status(runId)).toBe('waiting_approval');
      expect((await h.calls()).length).toBe(callsBefore);
      await h.client.approvals.answer({ approvalId: fresh.id ?? '', answer: 'allow-once' });
      await expect.poll(() => h.status(runId), POLL).toBe('completed');
      expect(readFileSync(join(h.outputDir, 'retry.md'), 'utf8')).toBe('# x\n');
      expect(agentText(h, runId)).toContain('Written after retry.');
      const done = callRows(h, runId, 'write_file').filter((c) => c.status === 'done');
      expect(done).toHaveLength(1);
    });
  },
);

describe(
  'adv-m3 engine #2, #6: limit approvals, pause, steer (L06 rows 7, 9, 16, 18, 20)',
  {
    timeout: 30_000,
  },
  () => {
    /** Five model calls with a tool call each reach `max_steps_per_run = 5`; the sixth asks. */
    const limitScript: FakeScriptInput = {
      turns: [
        ...[1, 2, 3, 4, 5].map((n) => turn([call('fixture_write', { note: `n${n.toString()}` })])),
        turn([{ text: 'Finished after the limit.' }]),
      ],
    };

    async function atLimit(mode: PermissionMode = 'full-access') {
      const h = await open(limitScript, mode);
      h.core.db.conn
        .prepare('update agents set max_steps_per_run = 5 where id = ?')
        .run(h.agent.id);
      const runId = await h.send('do one thing');
      const limit = await firstPending(h, 'limit');
      expect(h.status(runId)).toBe('waiting_approval');
      return { h, runId, limit };
    }

    it('row 18 → 20 → 9: paused on a limit approval, resumed, answered `continue`: the run is driven to the end', async () => {
      const { h, runId, limit } = await atLimit();
      await h.client.runs.pause({ runId });
      expect(h.status(runId)).toBe('paused');
      await h.client.runs.resume({ runId });
      expect(h.status(runId)).toBe('waiting_approval');
      await h.client.approvals.answer({ approvalId: limit.id, answer: 'continue' });
      await expect.poll(() => h.status(runId), POLL).toBe('completed');
      expect(agentText(h, runId)).toContain('Finished after the limit.');
      // The `continue` grant is used: no second limit approval for the same run.
      const asked = h.core.db.conn
        .prepare("select count(*) from approvals where run_id = ? and kind = 'limit'")
        .pluck()
        .get(runId);
      expect(asked).toBe(1);
    });

    for (const cause of ['wall_time', 'consecutive_failures'] as const) {
      it(`r2 N8: a fresh drive applies continue to ${cause} only`, async () => {
        const turns =
          cause === 'wall_time'
            ? [turn([call('fixture_slow', { note: 'wait' })])]
            : [
                turn(Array.from({ length: 10 }, (_, i) => call('fixture_fail', { n: i }))),
                turn([call('fixture_fail', { n: 11 })]),
              ];
        const h = await open(
          { turns: [...turns, turn([{ text: 'Finished after the grant.' }])] },
          'full-access',
        );
        h.core.db.conn
          .prepare('update agents set max_run_minutes = 1 where id = ?')
          .run(h.agent.id);
        const runId = await h.send('try a tool');
        if (cause === 'wall_time') {
          await expect.poll(() => startedOrder(h, runId), POLL).toEqual(['fixture_slow']);
          h.clock.advance(60_001);
        }
        const id = () =>
          h.core.db.conn
            .prepare(
              "select id from approvals where kind = 'limit' and run_id = ? and state = 'pending'",
            )
            .pluck()
            .get(runId) as string | undefined;
        await expect.poll(id, POLL).toBeDefined();
        const approvalId = id();
        if (!approvalId) throw new Error('no limit approval');
        await h.client.runs.pause({ runId });
        await settle();
        await h.client.approvals.answer({ approvalId, answer: 'continue' });
        expect(h.status(runId)).toBe('paused');
        const grant = vi.spyOn((await core()).loop, 'continued');
        try {
          await h.client.runs.resume({ runId });
          await expect
            .poll(() => {
              tick(h, runId);
              return grant.mock.calls.length;
            }, POLL)
            .toBe(1);
          expect(grant).toHaveBeenCalledWith(runId, cause);
          await expect.poll(() => tick(h, runId), POLL).toBe('completed');
          expect(agentText(h, runId)).toContain('Finished after the grant.');
          expect(id()).toBeUndefined();
        } finally {
          grant.mockRestore();
          if (h.status(runId) !== 'completed') await h.client.runs.stop({ runId });
        }
      });
    }

    it('#6: a steer during a limit approval is a deny: no `continue` grant, the limit asks again', async () => {
      const { h, runId, limit } = await atLimit();
      const callsBefore = (await h.calls()).length;
      await h.send('actually, wait', 'steer');
      await expect.poll(() => approvalRow(h, limit.id).state, POLL).toBe('cancelled');
      expect(approvalRow(h, limit.id).resolution_reason).toBe('superseded');
      // Re-evaluated at the next step: a new limit approval, and no model call was made.
      await expect
        .poll(
          () =>
            h.core.db.conn
              .prepare(
                "select count(*) from approvals where run_id = ? and kind = 'limit' and state = 'pending'",
              )
              .pluck()
              .get(runId),
          POLL,
        )
        .toBe(1);
      expect(h.status(runId)).toBe('waiting_approval');
      expect((await h.calls()).length).toBe(callsBefore);
    });
  },
);

function expectInputDeadline(h: Harness, requestId: string): void {
  const db = h.core.db.conn;
  const expected = db
    .prepare('select expires_at from agent_inputs where id = ?')
    .pluck()
    .get(requestId) as number;
  const actual = db
    .prepare(
      `select json_extract(payload, '$.block.expiresAt') from session_events
         where type = 'message.block_closed' and json_extract(payload, '$.block.id') = ?`,
    )
    .pluck()
    .get(requestId);
  expect(actual).toBe(new Date(expected).toISOString());
}

describe('adv-m3 engine #4: waiting_input (L06 rows 8, 9, 12b; §5.4)', { timeout: 60_000 }, () => {
  const askScript = (done: string): FakeScriptInput => ({
    turns: [
      turn([
        call('ask_user', {
          title: 'Which colour?',
          fields: [{ id: 'colour', kind: 'text', label: 'Colour' }],
        }),
      ]),
      turn([{ text: done }], { toolResultFor: 'ask_user' }),
    ],
  });

  const pendingInput = (h: Harness, runId: string) =>
    h.core.db.conn
      .prepare("select id from agent_inputs where run_id = ? and state = 'pending'")
      .pluck()
      .get(runId) as string | undefined;

  it('L08 AC 15: inherited property names cannot satisfy a required form field', async () => {
    const h = await open(
      {
        turns: [
          turn([
            call('ask_user', {
              title: 'Which builder?',
              fields: [{ id: 'constructor', kind: 'text', label: 'Builder', required: true }],
            }),
          ]),
          turn([{ text: 'Received.' }], { toolResultFor: 'ask_user' }),
        ],
      },
      'ask',
    );
    const runId = await h.send('pick a builder');
    await expect.poll(() => h.status(runId), POLL).toBe('waiting_input');
    const requestId = pendingInput(h, runId);
    if (!requestId) throw new Error('no agent input');
    await expect(h.client.toolInputs.answer({ requestId, values: {} })).rejects.toMatchObject({
      code: 'tool.input_invalid',
    });
    expect(pendingInput(h, runId)).toBe(requestId);
    await h.client.toolInputs.answer({ requestId, values: { constructor: 'builder' } });
    await expect.poll(() => h.status(runId), POLL).toBe('completed');
  });

  it('row 8 → 9: ask_user waits in waiting_input without a slot; the answer resumes the run', async () => {
    const h = await open(askScript('Blue it is.'), 'ask');
    h.core.db.conn.prepare('update agents set task_limit = 1 where id = ?').run(h.agent.id);
    const runId = await h.send('pick a colour');
    await expect.poll(() => h.status(runId), POLL).toBe('waiting_input');
    const requestId = pendingInput(h, runId);
    if (!requestId) throw new Error('no agent input');
    expectInputDeadline(h, requestId);
    // §5.4: a run waiting on a person holds no slot; another run of the agent may run meanwhile.
    const slots = h.core.db.conn
      .prepare("select count(*) from runs where agent_id = ? and status = 'running'")
      .pluck()
      .get(h.agent.id);
    expect(slots).toBe(0);
    await h.client.toolInputs.answer({ requestId, values: { colour: 'blue' } });
    await expect.poll(() => h.status(runId), POLL).toBe('completed');
    expect(agentText(h, runId)).toContain('Blue it is.');
    const states = h.core.db.conn
      .prepare(
        `select json_extract(payload, '$.to') from session_events
          where run_id = ? and type = 'run.state_changed' order by seq`,
      )
      .pluck()
      .all(runId);
    expect(states).toEqual(['running', 'waiting_input', 'running', 'completed']);
  });

  it('r2 N7: a steer closing an input restarts the running clock and enforces the remaining time', async () => {
    const h = await open({
      turns: [
        ...askScript('ignored').turns.slice(0, 1),
        turn([call('fixture_slow', { note: 'after steer' })]),
        turn([{ text: 'Done after continue.' }]),
      ],
    });
    h.core.db.conn.prepare('update agents set max_run_minutes = 1 where id = ?').run(h.agent.id);
    const runId = await h.send('pick a colour');
    const { loop } = await core();
    try {
      await expect.poll(() => h.status(runId), POLL).toBe('waiting_input');
      h.clock.advance(120_000);
      expect(loop.runningMs(runId)).toBe(0);
      expect(await h.send('wait a minute', 'steer')).toBe(runId);
      await expect.poll(() => startedOrder(h, runId), POLL).toContain('fixture_slow');
      h.clock.advance(15_000);
      expect(loop.runningMs(runId)).toBe(15_000);
      h.clock.advance(45_001);
      await expect.poll(() => h.status(runId), POLL).toBe('waiting_approval');
      const limit = await firstPending(h, 'limit');
      expect(limit.runId).toBe(runId);
      await h.client.approvals.answer({ approvalId: limit.id, answer: 'continue' });
      await expect.poll(() => tick(h, runId), POLL).toBe('completed');
    } finally {
      if (h.status(runId) !== 'completed') await h.client.runs.stop({ runId });
    }
  });

  it('r2 N7: stop cancels the pending input without restarting the clock', async () => {
    const h = await open(askScript('unreachable'));
    const runId = await h.send('pick a colour');
    await expect.poll(() => h.status(runId), POLL).toBe('waiting_input');
    const enter = vi.spyOn((await core()).loop, 'enterRunning');
    try {
      await h.client.runs.stop({ runId });
      await settle();
      expect(h.status(runId)).toBe('cancelled');
      expect(pendingInput(h, runId)).toBeUndefined();
      expect(enter).not.toHaveBeenCalledWith(runId);
    } finally {
      enter.mockRestore();
    }
  });

  it('row 12b: an expired input returns the run to running with `answered: false`', async () => {
    const h = await open(askScript('No answer, moving on.'), 'ask');
    const runId = await h.send('pick a colour');
    await expect.poll(() => h.status(runId), POLL).toBe('waiting_input');
    h.clock.advance(DAY + 1_000);
    await expect.poll(() => h.status(runId), POLL).toBe('completed');
    expect(agentText(h, runId)).toContain('No answer, moving on.');
    const expired = h.core.db.conn
      .prepare("select count(*) from agent_inputs where run_id = ? and state = 'expired'")
      .pluck()
      .get(runId);
    expect(expired).toBe(1);
  });
});

describe(
  'adv-m3 engine #5: a held(budget) run returns on budget.changed (L06 row 29)',
  {
    timeout: 30_000,
  },
  () => {
    it('a budget raised (budget.changed) returns the held run to the queue, where it runs', async () => {
      const h = await open(
        {
          turns: [
            turn([
              call('request_decision', {
                title: 'Go on?',
                options: [
                  { id: 'yes', label: 'Yes' },
                  { id: 'no', label: 'No' },
                ],
              }),
            ]),
            turn([{ text: 'First done.' }], { toolResultFor: 'request_decision' }),
            turn([{ text: 'Second done.' }], { lastUserIncludes: 'second' }),
          ],
        },
        'ask',
      );
      const first = await h.send('first');
      await expect.poll(() => h.status(first), POLL).toBe('waiting_input');
      const second = await h.send('second');
      expect(h.status(second)).toBe('queued');
      // Row 28a from `queued`: an agent-day budget is exceeded.
      h.core.db.write((tx) => {
        tx.conn
          .prepare(
            "update runs set status = 'held', hold_reason = 'budget', held_since = ? where id = ?",
          )
          .run(h.clock.now(), second);
      });
      const requestId = h.core.db.conn
        .prepare("select id from agent_inputs where run_id = ? and state = 'pending'")
        .pluck()
        .get(first) as string;
      expectInputDeadline(h, requestId);
      await h.client.toolInputs.answer({ requestId, optionId: 'yes' });
      await expect.poll(() => h.status(first), POLL).toBe('completed');
      expect(tick(h, second)).toBe('held');
      // A run limit asks for approval. Editing it cannot release a period hold.
      await h.client.guardrails.setBudget({
        scope: 'run',
        agentId: h.agent.id as never,
        limitMicroUsd: 3_000_000,
      });
      expect(tick(h, second)).toBe('held');
      await h.client.guardrails.setBudget({
        scope: 'agent-day',
        agentId: h.agent.id as never,
        limitMicroUsd: 50_000_000,
      });
      await expect.poll(() => tick(h, second), POLL).toBe('completed');
      expect(agentText(h, second)).toContain('Second done.');
    });
  },
);

describe(
  'adv-m3 engine #5: an unreachable provider holds the run offline, retried after 60 s (row 31, §4.2)',
  {
    timeout: 30_000,
  },
  () => {
    it('adv-m3 r2 N13: an unavailable ledger cannot turn a network failure into a terminal run', async () => {
      const h = await open(
        { turns: Array.from({ length: 3 }, () => ({ error: { kind: 'network' as const } })) },
        'ask',
      );
      const db = h.core.db.conn;
      db.exec(`create temp trigger ledger_unavailable before insert on usage_events
        when new.purpose = 'chat' begin select raise(abort, 'ledger unavailable'); end`);
      try {
        const runId = await h.send('offline');
        await expect
          .poll(() => {
            h.clock.advance(1_000);
            return ['held', 'failed'].includes(h.status(runId) ?? '');
          }, POLL)
          .toBe(true);
        expect(db.prepare('select status,hold_reason from runs where id=?').get(runId)).toEqual({
          status: 'held',
          hold_reason: 'offline',
        });
        expect(
          db.prepare('select count(*) from usage_events where run_id=?').pluck().get(runId),
        ).toBe(0);
        await h.client.runs.stop({ runId });
      } finally {
        db.exec('drop trigger ledger_unavailable');
      }
    });

    it('row 31 → held(offline); the pass after 60 s runs it again', async () => {
      const h = await open(
        {
          turns: [
            { error: { kind: 'network' } },
            { error: { kind: 'network' } },
            { error: { kind: 'network' } },
            turn([{ text: 'Back online.' }]),
          ],
        },
        'ask',
      );
      const runId = await h.send('hello');
      // L06 row 31 parks an offline run before an ordinary retry could consume the reply.
      await expect
        .poll(() => {
          h.clock.advance(1_000);
          return h.status(runId);
        }, POLL)
        .toBe('held');
      expect(
        h.core.db.conn.prepare('select hold_reason from runs where id = ?').pluck().get(runId),
      ).toBe('offline');
      expect(rowsOf(h, runId).ledger).toBe(3);
      const asked = () => server.requests.filter((r) => r.method === 'GET').length;
      const before = asked();
      h.clock.advance(5_000);
      expect(h.status(runId)).toBe('held');
      h.clock.advance(60_000);
      await expect.poll(() => (tick(h, runId), asked()), POLL).toBeGreaterThan(before);
      // A slow runner can lose this one question, and the next one comes after two minutes.
      await expect
        .poll(() => {
          h.clock.advance(1_000);
          return h.status(runId);
        }, POLL)
        .toBe('completed');
      expect(agentText(h, runId)).toContain('Back online.');
    });
  },
);

async function committedToolApproval(h: Harness, runId: string, signal: AbortSignal) {
  const decision = await committed(h.core, signal, () => {
    const state = h.status(runId);
    return state === 'running' || state === 'queued' ? undefined : (state ?? 'missing');
  });
  expect(decision).toBe('waiting_approval');
  const pending = (await h.pending()).filter((row) => row.runId === runId && row.kind === 'tool');
  const [approval] = pending;
  if (!approval || pending.length !== 1)
    throw new Error('Expected one pending tool approval for the run');
  return approval;
}

describe(
  'adv-m3 engine #7: no tool runs while its run is paused (L06 rows 18, 23, 21)',
  {
    timeout: 30_000,
  },
  () => {
    it('an approval answered while the run is paused leaves the call waiting; resume runs it once', async ({
      signal,
      onTestFailed,
    }) => {
      const h = await open(writeScript('paused.md', 'Written after resume.'), 'ask');
      const runId = await h.send('write paused.md');
      onTestFailed(async () => {
        if (h.status(runId) !== 'completed') await h.client.runs.stop({ runId });
      });
      const approval = await committedToolApproval(h, runId, signal);
      await h.client.runs.pause({ runId });
      expect(h.status(runId)).toBe('paused');
      await h.client.approvals.answer({ approvalId: approval.id, answer: 'allow-once' });
      for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r));
      expect(h.status(runId)).toBe('paused');
      expect(existsSync(join(h.outputDir, 'paused.md'))).toBe(false);
      expect(startedOrder(h, runId)).toEqual([]);
      expect(callRows(h, runId, 'write_file').map((c) => c.status)).toEqual(['awaiting_approval']);
      expect(
        h.core.db.conn.prepare('select status, resume_to from runs where id=?').get(runId),
      ).toEqual({ status: 'paused', resume_to: 'queued' });
      await h.client.runs.resume({ runId });
      h.clock.advance(0);
      expect(await terminalRun(h.core, runId, signal)).toBe('completed');
      expect(readFileSync(join(h.outputDir, 'paused.md'), 'utf8')).toBe('# x\n');
      expect(callRows(h, runId, 'write_file').map((c) => c.status)).toEqual(['done']);
      expect(agentText(h, runId)).toContain('Written after resume.');
    });
  },
);

/** Tool calls of the run in the order they started (`tool.started` events). */
function startedOrder(h: Harness, runId: string): string[] {
  return h.core.db.conn
    .prepare(
      `select c.tool_name from session_events e join tool_calls c
          on c.step_id = json_extract(e.payload, '$.stepId')
        where e.run_id = ? and e.type = 'tool.started' order by e.seq`,
    )
    .pluck()
    .all(runId) as string[];
}

/** Lets the in-process promise chains settle without moving the fake clock. */
async function settle() {
  for (let i = 0; i < 30; i += 1) await new Promise((r) => setImmediate(r));
}

/** Advances the fake clock in 1 s steps until the run reaches `want` (a sleeping call ends). */
async function until(h: Harness, runId: string, want: string) {
  await expect
    .poll(() => {
      h.clock.advance(1_000);
      return h.status(runId);
    }, POLL)
    .toBe(want);
}

describe(
  'adv-m3 r2 N1: an approved call is never skipped; later approvals stay answerable (rows 10, 23)',
  { timeout: 30_000 },
  () => {
    const pairScript = (done: string): FakeScriptInput => ({
      turns: [
        turn([call('fixture_write', { note: 'a' }), call('fixture_slow', { note: 'b' })]),
        turn([{ text: done }], { toolResultFor: 'fixture_slow' }),
      ],
    });

    it('[approval call, slow call]: pause → allow → resume runs the approved call first, then the slow one', async () => {
      const h = await open(pairScript('Both ran.'), 'ask');
      const runId = await h.send('write then wait');
      const approval = await firstPending(h, 'tool');
      await h.client.runs.pause({ runId });
      await h.client.approvals.answer({ approvalId: approval.id, answer: 'allow-once' });
      await settle();
      h.clock.advance(0);
      await settle();
      // Nothing of the step runs while the run is paused.
      expect(h.status(runId)).toBe('paused');
      expect(startedOrder(h, runId)).toEqual([]);
      await h.client.runs.resume({ runId });
      await until(h, runId, 'completed');
      expect(startedOrder(h, runId)).toEqual(['fixture_write', 'fixture_slow']);
      expect(callRows(h, runId, 'fixture_write').map((c) => c.status)).toEqual(['done']);
      expect(agentText(h, runId)).toContain('Both ran.');
    });

    it('row 10: an allow that finds no free slot holds the run; the call runs once a slot frees, before the slow one', async () => {
      const h = await open(pairScript('Ran after the slot freed.'), 'ask');
      h.core.db.conn.prepare('update agents set task_limit = 1 where id = ?').run(h.agent.id);
      const runId = await h.send('write then wait');
      const approval = await firstPending(h, 'tool');
      // Another run of the agent takes its only slot while this one waits.
      const conn = h.core.db.conn;
      conn.exec('drop table if exists temp.busy_run');
      conn.prepare('create temp table busy_run as select * from runs where id = ?').run(runId);
      conn.exec(
        "update temp.busy_run set id = 'run_busy_slot', status = 'running', queue_ord = queue_ord + 1000",
      );
      conn.exec('insert into runs select * from temp.busy_run');
      await h.client.approvals.answer({ approvalId: approval.id, answer: 'allow-once' });
      expect(h.status(runId)).toBe('held');
      await settle();
      h.clock.advance(0);
      await settle();
      expect(h.status(runId)).toBe('held');
      expect(startedOrder(h, runId)).toEqual([]);
      conn.prepare("update runs set status = 'cancelled' where id = 'run_busy_slot'").run();
      // The scheduler's next pass (every 5 s) finds the slot free (row 4).
      await until(h, runId, 'completed');
      expect(startedOrder(h, runId)).toEqual(['fixture_write', 'fixture_slow']);
      expect(agentText(h, runId)).toContain('Ran after the slot freed.');
    });

    it('[two approval calls]: the second is raised only once the run runs again, and its answer is accepted', async ({
      signal,
      onTestFailed,
    }) => {
      const h = await open(
        {
          turns: [
            turn([call('fixture_write', { note: 'one' }), call('fixture_write', { note: 'two' })]),
            turn([{ text: 'Two writes.' }], { toolResultFor: 'fixture_write' }),
          ],
        },
        'ask',
      );
      const runId = await h.send('write twice');
      onTestFailed(async () => {
        if (h.status(runId) !== 'completed') await h.client.runs.stop({ runId });
      });
      const first = await committedToolApproval(h, runId, signal);
      await h.client.runs.pause({ runId });
      await h.client.approvals.answer({ approvalId: first.id, answer: 'allow-once' });
      await settle();
      h.clock.advance(0);
      await settle();
      // The second call is not asked about while the run is paused.
      expect((await h.pending()).filter((a) => a.kind === 'tool')).toHaveLength(0);
      expect(
        h.core.db.conn.prepare('select status, resume_to from runs where id=?').get(runId),
      ).toEqual({ status: 'paused', resume_to: 'queued' });
      await h.client.runs.resume({ runId });
      h.clock.advance(0);
      const second = await committedToolApproval(h, runId, signal);
      expect(second.id).not.toBe(first.id);
      await h.client.approvals.answer({ approvalId: second.id, answer: 'allow-once' });
      h.clock.advance(0);
      expect(await terminalRun(h.core, runId, signal)).toBe('completed');
      expect(callRows(h, runId, 'fixture_write').map((c) => c.status)).toEqual(['done', 'done']);
      expect(startedOrder(h, runId)).toEqual(['fixture_write', 'fixture_write']);
      expect(agentText(h, runId)).toContain('Two writes.');
    });
  },
);

/** Rows the run has written: its steps, agent messages, session events and ledger rows. */
function rowsOf(h: Harness, runId: string) {
  const n = (sql: string) => h.core.db.conn.prepare(sql).pluck().get(runId) as number;
  return {
    steps: n('select count(*) from steps where run_id = ?'),
    messages: n("select count(*) from messages where run_id = ? and author_kind = 'agent'"),
    events: n('select count(*) from session_events where run_id = ?'),
    ledger: n('select count(*) from usage_events where run_id = ?'),
    holds: n(
      `select count(*) from session_events where run_id = ? and type = 'run.state_changed'
          and json_extract(payload, '$.to') = 'held'`,
    ),
  };
}

/** Lets the loopback probe settle between simulated minutes. */
async function pass(h: Harness, ms: number) {
  const step = 60_000;
  for (let t = 0; t < ms; t += step) {
    h.clock.advance(step);
    for (let i = 0; i < 40; i += 1) await new Promise((r) => setImmediate(r));
  }
}

const HOUR = 60 * 60_000;
const network = { error: { kind: 'network' as const } };

describe(
  'adv-m3 r2 N4: condition holds neither spin nor grow the transcript (§4.2)',
  { timeout: 60_000 },
  () => {
    it('offline for 8 hours: the provider is probed without dispatching the run; nothing is written', async () => {
      const h = await open(
        { turns: [network, network, network, turn([{ text: 'Back.' }])] },
        'ask',
      );
      const runId = await h.send('hello');
      await until(h, runId, 'held');
      const before = rowsOf(h, runId);
      const probes = () => server.requests.filter((r) => r.method === 'GET').length;
      const probesBefore = probes();
      providerDown = true;
      try {
        await pass(h, 8 * HOUR);
      } finally {
        providerDown = false;
      }
      expect(h.status(runId)).toBe('held');
      expect(rowsOf(h, runId)).toEqual(before);
      // 60 s, then doubling to 30 min: about twenty probes in 8 hours, not 480.
      const asked = probes() - probesBefore;
      expect(asked).toBeGreaterThan(0);
      expect(asked).toBeLessThanOrEqual(24);
      // Back online: the next probe answers and the run goes on.
      await pass(h, 30 * 60_000);
      await until(h, runId, 'completed');
      expect(agentText(h, runId)).toContain('Back.');
    });

    it('a provider that answers its probe but keeps failing the call is tried a bounded number of times in 8 hours', async () => {
      const h = await open({ turns: Array.from({ length: 600 }, () => network) }, 'ask');
      // Neither loop limit stops the run first (the wall clock runs during each try).
      h.core.db.conn
        .prepare('update agents set max_run_minutes = 240, max_steps_per_run = 500 where id = ?')
        .run(h.agent.id);
      const runId = await h.send('hello');
      try {
        await until(h, runId, 'held');
        await pass(h, 8 * HOUR);
        const rows = rowsOf(h, runId);
        expect(h.status(runId)).toBe('held');
        // Each try doubles the dwell (60 s up to 30 min): ~20 tries, not 480.
        expect(rows.holds).toBeGreaterThan(1);
        expect(rows.holds).toBeLessThanOrEqual(24);
        expect(rows.steps).toBeLessThanOrEqual(24);
        expect(rows.messages).toBeLessThanOrEqual(24);
      } finally {
        // A late probe could let this run consume the next test's script on the shared connection.
        await h.client.runs.stop({ runId });
      }
      expect(h.status(runId)).toBe('cancelled');
    });

    for (const reason of ['storage', 'credentials'] as const) {
      it(`a ${reason} hold the probe cannot see dwells before the run tries again (no loop)`, async ({
        signal,
      }) => {
        const h = await open(
          {
            turns: [
              turn([
                call('request_decision', {
                  title: 'Go on?',
                  options: [
                    { id: 'yes', label: 'Yes' },
                    { id: 'no', label: 'No' },
                  ],
                }),
              ]),
              turn([{ text: 'First done.' }], { toolResultFor: 'request_decision' }),
              turn([{ text: `After ${reason}.` }], { lastUserIncludes: 'second' }),
            ],
          },
          'ask',
        );
        const first = await h.send('first');
        // Storage measurement can still be in progress when a fixed polling window ends.
        const decision = await committed(h.core, signal, () => {
          const state = h.status(first);
          return state === 'running' ? undefined : (state ?? 'missing');
        });
        expect(decision, 'The first turn must reach its decision').toBe('waiting_input');
        const requestId = h.core.db.conn
          .prepare("select id from agent_inputs where run_id = ? and state = 'pending'")
          .pluck()
          .get(first) as string;
        expect(requestId).toMatch(/^dec_/);
        expect((await h.calls()).length).toBe(1);
        const second = await h.send('second');
        expect(h.status(second)).toBe('queued');
        // Row 31 left the run held while the disk guard and the vault look fine.
        h.core.db.conn
          .prepare("update runs set status = 'held', hold_reason = ?, held_since = ? where id = ?")
          .run(reason, h.clock.now(), second);
        await h.client.toolInputs.answer({ requestId, optionId: 'yes' });
        expect(await terminalRun(h.core, first, signal)).toBe('completed');
        expect(agentText(h, first)).toContain('First done.');
        const dwell = 30_000;
        h.clock.advance(dwell - 1);
        expect(h.status(second)).toBe('held');
        expect(rowsOf(h, second)).toMatchObject({ steps: 0, ledger: 0 });
        // The first scheduler pass after the dwell is at most 5 s later.
        h.clock.advance(1 + 5_000);
        expect(h.status(second)).toBe('running');
        expect(await terminalRun(h.core, second, signal)).toBe('completed');
        expect(rowsOf(h, second).ledger).toBe(1);
        expect(agentText(h, second)).toContain(`After ${reason}.`);
      });
    }
  },
);
