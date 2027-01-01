import { nativeDefinitions } from '../../../../test/fixtures/tools/catalogue';
import { terminalRun } from './testing-run';
import { existsSync, linkSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CreationForm } from '@koda/contracts/entities/agent';
import type { PermissionMode } from '@koda/contracts/entities/common';
import type { KodaClient } from '@koda/contracts/rpc';
import { toKodaError } from '@koda/contracts/errors';
import type { FakeScriptInput } from '../../../../test/fake-model';
import {
  defaultRoutes,
  startFakeProviderServer,
  type FakeProviderServer,
} from '../../../../test/fake-provider-http';
import { RUN_FIXTURES } from '../../../../test/fixtures/runs';
import { sandboxOrSkip, tempDir } from '../../kernel/testing';
import {
  connectFakeOllama,
  createInProcessClient,
  fakeHostBridge,
  fakeOsUser,
  openTestCore,
  testKeyWrapper,
} from '../testing';

/**
 * The tool path of the run driver on a composed Core (M3 exit gate): the Core's scripted player
 * (R125) answers the fake Ollama connection, the model calls a tool, L09 decides, A asks, the
 * answer runs the tool through L08's pipeline and the run completes.
 */

const PASS = 'runner tools pass phrase';

let server: FakeProviderServer;
beforeAll(async () => {
  server = await startFakeProviderServer([...defaultRoutes]);
});
afterAll(() => server.close());

/**
 * One composed Core for the whole file: the sandbox library is a process singleton, and a second
 * Core in the same process would find it bound to the first one's closed egress proxy. Each test
 * gets its own agent, conversation and script.
 */
let shared:
  | {
      t: ReturnType<typeof openTestCore>;
      home: ReturnType<typeof tempDir>;
      client: KodaClient;
      model: { providerId: string; modelId: string };
    }
  | undefined;
afterAll(() => {
  shared?.t.close();
  shared?.home.cleanup();
});

let agents = 0;
function form_(model: { providerId: string; modelId: string }, mode: PermissionMode): CreationForm {
  agents += 1;
  return {
    templateId: null,
    name: `Rune ${agents.toString()}`,
    role: 'Engineer',
    description: '',
    mascot: { seed: 'rune', shape: 'circle', hue: 'moss', accessory: 'none' },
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
  model: { providerId: string; modelId: string };
  outputDir: string;
  send(text: string, delivery?: 'queue' | 'steer'): Promise<string>;
  status(runId: string): string | undefined;
  pending(): Promise<{ id: string; kind: string; runId: string | null }[]>;
  calls(): Promise<Record<string, unknown>[]>;
}

async function core() {
  if (shared) return shared;
  const home = tempDir('koda-runner-tools-home-');
  const t = openTestCore({}, undefined, {
    ports: {
      // The host's own platform: the processes area probes and spawns for it (Seatbelt on macOS,
      // taskkill on Windows). The test Core's default `linux` sent macOS to `bwrap` (missing,
      // so every `execute` was denied before it could ask) and Windows to `kill(-pgid)`.
      runtime: { platform: process.platform, node: process.versions.node },
      hostBridge: fakeHostBridge({ 'vault.anchorRead': () => ({ unsupported: true }) }),
      keyWrapper: testKeyWrapper(),
      osUser: fakeOsUser({ homeDir: home.path }),
      network: { testProviderBase: server.url },
    },
  });
  const client = createInProcessClient(t.core);
  await client.vault.setup({ method: 'passphrase', passphrase: PASS });
  const model = await connectFakeOllama(client, server.url);
  shared = { t, home, client, model };
  return shared;
}

async function open(script: FakeScriptInput, mode: PermissionMode = 'ask'): Promise<Harness> {
  const { t, client, model } = await core();
  await client.test.fakeModel.load({ connectionId: model.providerId, script });
  const agent = (await client.agents.create({ form: form_(model, mode) })).value;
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
    model,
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

// A hosted Windows runner can stand still for more than ten seconds right after it starts: in run
// 52436308580 a driver test without processes or network took 13 s in the same minute. No case
// waits for these limits; they only bound a hang.
const POLL = { timeout: process.env.CI ? 25_000 : 10_000 };
const LIMIT = { timeout: process.env.CI ? 90_000 : 30_000 };

/**
 * What a failed wait reports beside its assertion: the run, its tool calls (status, error code,
 * the start of the result the model saw), its processes and the local sandbox row, so a failure
 * on a system nobody here runs (macOS, Windows CI) explains itself.
 */
async function explain(h: Harness, runId: string): Promise<string> {
  const db = h.core.db.conn;
  const calls = db
    .prepare(
      `select tool_name, status, error_code, substr(result_preview, 1, 600) as result
         from tool_calls where run_id = ?`,
    )
    .all(runId);
  const processes = db
    .prepare('select pid, pgid, ended_at, exit_code from processes where run_id = ?')
    .all(runId);
  const sandbox = await h.client.guardrails
    .state({})
    .then((state) => state.sandbox)
    .catch((error: unknown) => String(error));
  const facts = { platform: process.platform, run: h.status(runId), calls, processes, sandbox };
  return JSON.stringify(facts, null, 1);
}

async function explained<T>(h: Harness, runId: string, wait: Promise<T>): Promise<T> {
  try {
    return await wait;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${message}\n--- run facts ---\n${await explain(h, runId)}`, {
      cause: error,
    });
  }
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

describe('the tool path on a composed Core (M3 exit gate)', LIMIT, () => {
  it('L06 §5 exit gate: a write that needs approval waits; allow-once runs it and the run completes', async () => {
    const h = await open(RUN_FIXTURES.writeNeedsApproval, 'ask');
    const runId = await h.send('please write notes');
    await expect.poll(() => h.status(runId), POLL).toBe('waiting_approval');
    const [approval] = await h.pending();
    expect(approval).toMatchObject({ kind: 'tool', runId });
    const file = join(h.outputDir, 'notes.md');
    expect(existsSync(file)).toBe(false);
    if (!approval) return;
    await h.client.approvals.answer({ approvalId: approval.id, answer: 'allow-once' });
    await expect.poll(() => h.status(runId), POLL).toBe('completed');
    expect(readFileSync(file, 'utf8')).toBe('# Notes\n');
    expect(agentText(h, runId)).toContain('Done: notes.md is written.');
  });

  it('L09 §5.8.2 step 2: the approval is a decision block on the agent message; the answer resolves it', async () => {
    const h = await open(RUN_FIXTURES.writeNeedsApproval, 'ask');
    const runId = await h.send('please write notes');
    await expect.poll(() => h.status(runId), POLL).toBe('waiting_approval');
    const [approval] = await h.pending();
    if (!approval) throw new Error('no approval');
    const request = await h.client.approvals.get({ approvalId: approval.id });
    await expect
      .poll(() => decisionBlock(h, approval.id), POLL)
      .toMatchObject({
        type: 'decision',
        id: approval.id,
        expiresAt: request.expiresAt,
        title: 'pending.approval.tool',
        options: expect.arrayContaining([
          expect.objectContaining({ id: 'allow-once', label: 'pending.option.allow-once' }),
          expect.objectContaining({ id: 'deny', tone: 'danger' }),
        ]),
      });
    expect(decisionBlock(h, approval.id)?.resolvedOptionId).toBeUndefined();
    await h.client.approvals.answer({ approvalId: approval.id, answer: 'allow-once' });
    await expect.poll(() => h.status(runId), POLL).toBe('completed');
    expect(decisionBlock(h, approval.id)?.resolvedOptionId).toBe('allow-once');
  });

  it('L09 §5.8.2 step 2: a superseded approval shows its block closed as superseded', async () => {
    const h = await open(
      {
        turns: [
          turn([call('write_file', { path: 'sup.md', content: 'x' })]),
          turn([{ text: 'Fine.' }], { lastUserIncludes: 'skip it' }),
        ],
      },
      'ask',
    );
    const runId = await h.send('write sup.md');
    await expect.poll(() => h.status(runId), POLL).toBe('waiting_approval');
    const [approval] = await h.pending();
    if (!approval) throw new Error('no approval');
    await expect.poll(() => decisionBlock(h, approval.id)?.id, POLL).toBe(approval.id);
    await h.send('skip it', 'steer');
    await expect
      .poll(() => decisionBlock(h, approval.id)?.resolvedOptionId, POLL)
      .toBe('superseded');
  });
});

/** The decision block of an approval as the transcript shows it (latest close or update). */
function decisionBlock(h: Harness, approvalId: string) {
  const payload = h.core.db.conn
    .prepare(
      `select payload from session_events
         where type in ('message.block_closed', 'message.block_updated')
           and json_extract(payload, '$.block.id') = ?
         order by seq desc limit 1`,
    )
    .pluck()
    .get(approvalId) as string | undefined;
  if (!payload) return undefined;
  return (
    JSON.parse(payload) as {
      block: { type: string; id: string; resolvedOptionId?: string; title: string };
    }
  ).block;
}

// Windows has no local sandbox (L09 §5.10 Windows row): there the call runs unconfined, which
// says nothing about the sandbox this case is about.
const SANDBOXED = process.platform !== 'win32';

describe.skipIf(!SANDBOXED)('sandboxed shell in a scripted run (P2 item, L09 §5.10)', LIMIT, () => {
  it('L09 AC 45: one review quarantines confined instructions and CI without replaying the shell', async (ctx) => {
    const command = 'mkdir -p sub && echo keep > sub/AGENTS.md && echo ci > sub/.gitlab-ci.yml';
    const h = await open({
      turns: [
        turn([call('shell', { command })]),
        turn([call('read_file', { path: 'sub/AGENTS.md' })]),
        turn([{ text: 'Finished.' }]),
      ],
    });
    const state = await h.client.guardrails.state({});
    sandboxOrSkip(
      state.sandbox.some((target) => target.status === 'active'),
      ctx,
    );
    const runId = await h.send('run the build');
    await answerFirst(h, runId, 'allow-once');
    await explained(h, runId, expect.poll(() => h.status(runId), POLL).toBe('completed'));
    expect(readFileSync(join(h.outputDir, 'sub', 'AGENTS.md'), 'utf8')).toBe('keep\n');
    expect(readFileSync(join(h.outputDir, 'sub/.gitlab-ci.yml'), 'utf8')).toBe('ci\n');
    expect(callRows(h, runId, 'read_file')[0]?.error_code).toBe('guardrail.denied');
    const reviews = await h.pending();
    expect(reviews).toEqual([{ id: expect.any(String), kind: 'instructions.write', runId }]);
    const review = reviews[0];
    if (!review) throw new Error('missing review');
    await h.client.approvals.answer({ approvalId: review.id, answer: 'allow-once' });
    expect(h.status(runId)).toBe('completed');
    expect(callRows(h, runId, 'shell')).toHaveLength(1);
    await h.client.test.fakeModel.load({
      connectionId: h.model.providerId,
      script: {
        turns: [turn([call('read_file', { path: 'sub/AGENTS.md' })]), turn([{ text: 'Done.' }])],
      },
    });
    const next = await h.send('read the reviewed version');
    await explained(h, next, expect.poll(() => h.status(next), POLL).toBe('completed'));
    expect(callRows(h, next, 'read_file')[0]?.status).toBe('done');
  });

  it('L09 AC 45: an ignore alias cannot filter listing or search before review', async (ctx) => {
    const h = await open({
      turns: [
        turn([
          call('shell', {
            command: 'mkdir sub && echo notes.txt > sub/AGENTS.md && echo report > sub/notes.txt',
          }),
        ]),
        turn([{ text: 'Finished.' }]),
      ],
    });
    const { sandbox } = await h.client.guardrails.state({});
    sandboxOrSkip(
      sandbox.some((target) => target.status === 'active'),
      ctx,
    );
    const runId = await h.send('write workspace files');
    await answerFirst(h, runId, 'allow-once');
    await explained(h, runId, expect.poll(() => h.status(runId), POLL).toBe('completed'));
    const [review] = await h.pending();
    if (review?.kind !== 'instructions.write') throw new Error('missing instructions review');
    const sub = join(h.outputDir, 'sub');
    linkSync(join(sub, 'AGENTS.md'), join(sub, '.gitignore'));
    const inspect = async () => {
      const turns = [
        turn([
          call('list_dir', { path: 'sub' }),
          call('search_files', { path: 'sub', pattern: 'report' }),
        ]),
        turn([{ text: 'Done.' }]),
      ];
      await h.client.test.fakeModel.load({ connectionId: h.model.providerId, script: { turns } });
      const id = await h.send('find my report');
      await explained(h, id, expect.poll(() => h.status(id), POLL).toBe('completed'));
      return h.core.db.conn
        .prepare(
          "select result_preview from tool_calls where run_id = ? and status = 'done' and tool_name in ('list_dir', 'search_files') order by tool_name",
        )
        .pluck()
        .all(id);
    };
    const matched = expect.stringContaining('notes.txt');
    expect.soft(await inspect()).toEqual([matched, matched]);
    await h.client.approvals.answer({ approvalId: review.id, answer: 'allow-once' });
    const hidden = expect.not.stringContaining('notes.txt');
    expect(await inspect()).toEqual([hidden, hidden]);
  });

  it('a `shell` call of a run runs under the real sandbox with the run scope', async (ctx) => {
    const h = await open(RUN_FIXTURES.shellCall, 'ask');
    const runId = await h.send('say hi');
    await expect
      .poll(
        () =>
          ['waiting_approval', 'completed', 'failed'].includes(h.status(runId) ?? '')
            ? 'settled'
            : 'no',
        POLL,
      )
      .toBe('settled');
    const [approval] = await h.pending();
    if (approval)
      await h.client.approvals.answer({ approvalId: approval.id, answer: 'allow-once' });
    await explained(h, runId, expect.poll(() => h.status(runId), POLL).toBe('completed'));
    const call = h.core.db.conn
      .prepare(
        "select status, error_code, result_preview from tool_calls where run_id = ? and tool_name = 'shell'",
      )
      .get(runId) as { status: string; error_code: string | null; result_preview: string | null };
    // Where bwrap/socat are missing or namespaces are restricted, execute is refused fail-closed.
    if (call.status === 'denied' || call.error_code === 'guardrail.denied')
      ctx.skip(`execute refused fail-closed: ${await explain(h, runId)}`);
    const facts = await explain(h, runId);
    expect(call.status, facts).toBe('done');
    expect(call.result_preview, facts).toContain('hi');
    expect(call.result_preview, facts).toContain('[exit code: 0]');
  });
});

// Windows: no sandbox, so shell egress is not enforced (L09 §5.10) and nothing raises one.
describe.skipIf(!SANDBOXED)('egress approvals (L09 §5.11, AC 26 approval half)', LIMIT, () => {
  const blockedHost = 'blocked.koda.test';
  const curlTo = (host: string) =>
    `curl -s -m 10 -o /dev/null -w "%{http_code}" http://${host}/x; echo`;
  const curlScriptFor = (hosts: string[]) =>
    ({
      turns: [
        {
          stream: [
            {
              toolCall: {
                name: 'shell',
                args: {
                  command: hosts.map(curlTo).join('; '),
                },
              },
            },
          ],
          usage: { input: 150, output: 12 },
        },
        {
          when: { toolResultFor: 'shell' },
          stream: [{ text: 'The host was blocked.' }],
          usage: { input: 190, output: 10 },
        },
      ],
    }) satisfies FakeScriptInput;
  const curlScript = curlScriptFor([blockedHost]);

  async function untilEgress(h: Harness, runId: string) {
    // The shell call itself asks first in `ask` mode.
    await explained(h, runId, expect.poll(() => h.status(runId), POLL).toBe('waiting_approval'));
    const [tool] = await h.pending();
    if (tool?.kind === 'tool')
      await h.client.approvals.answer({ approvalId: tool.id, answer: 'allow-once' });
    // Settled: an egress approval is pending, or the run ended.
    await explained(
      h,
      runId,
      expect
        .poll(
          async () =>
            (await h.pending()).some((a) => a.kind === 'egress') ||
            ['completed', 'failed'].includes(h.status(runId) ?? ''),
          { timeout: 20_000 },
        )
        .toBe(true),
    );
    const egress = (await h.pending()).find((a) => a.kind === 'egress');
    // Only a fail-closed refusal (no working sandbox) may end the run without one; anything else
    // (the command ran but the proxy saw nothing) is a failure, reported with its facts.
    const [call] = callRows(h, runId, 'shell');
    if (!egress && call?.error_code !== 'guardrail.denied') {
      throw new Error(`no egress approval was raised\n${await explain(h, runId)}`);
    }
    return egress;
  }

  it('adv-m3 r2 N9: resume asks about the host blocked just before the driver parked', async (ctx) => {
    const h = await open(curlScript, 'ask');
    const runId = await h.send('try a blocked connection');
    await explained(h, runId, expect.poll(() => h.status(runId), POLL).toBe('waiting_approval'));
    const [tool] = await h.pending();
    if (!tool) throw new Error('missing shell approval');
    // Force the row-19 interleaving at the end of the actual call, before the next driver tick.
    const db = h.core.db.conn;
    db.exec(`create temp trigger park_after_egress after update of status on tool_calls
        when new.tool_name='shell' and new.status='done'
        begin update runs set status='paused',resume_to='queued' where id=new.run_id; end`);
    try {
      await h.client.approvals.answer({ approvalId: tool.id, answer: 'allow-once' });
      await expect
        .poll(() => ['paused', 'completed', 'failed'].includes(h.status(runId) ?? ''), POLL)
        .toBe(true);
    } finally {
      db.exec('drop trigger park_after_egress');
    }
    if (callRows(h, runId, 'shell')[0]?.error_code === 'guardrail.denied') {
      ctx.skip('no working sandbox');
      return;
    }
    expect(h.status(runId)).toBe('paused');
    expect(await h.pending()).toEqual([]);
    await h.client.runs.resume({ runId });
    await expect
      .poll(() => {
        h.clock.advance(0);
        return ['waiting_approval', 'completed', 'failed'].includes(h.status(runId) ?? '');
      }, POLL)
      .toBe(true);
    const [card] = await h.pending();
    expect(card).toMatchObject({ kind: 'egress', runId });
    if (!card) throw new Error('missing egress approval');
    await h.client.approvals.answer({ approvalId: card.id, answer: 'deny' });
    await expect.poll(() => h.status(runId), POLL).toBe('completed');
    expect(callRows(h, runId, 'shell')).toHaveLength(1);
  });

  it('adv-m3 r2 N9: a step waits for each distinct blocked host before the next model call', async (ctx) => {
    const next = 'second.koda.test';
    const h = await open(curlScriptFor([blockedHost, next, blockedHost]), 'ask');
    const runId = await h.send('try both connections');
    const first = await untilEgress(h, runId);
    if (!first) {
      ctx.skip('no working sandbox');
      return;
    }
    await h.client.approvals.answer({ approvalId: first.id, answer: 'deny' });
    await expect
      .poll(async () => (await h.pending()).length > 0 || h.status(runId) === 'completed', POLL)
      .toBe(true);
    expect(h.status(runId)).toBe('waiting_approval');
    const [second] = await h.pending();
    if (!second) throw new Error('missing second approval');
    await h.client.approvals.answer({ approvalId: second.id, answer: 'deny' });
    await expect.poll(() => h.status(runId), POLL).toBe('completed');
    expect(
      h.core.db.conn
        .prepare("select target from approvals where kind='egress' and run_id=? order by target")
        .pluck()
        .all(runId),
    ).toEqual([blockedHost, next]);
  });

  it('L09 AC 26: a blocked host raises an egress approval; allow-once lets this run reach it', async (ctx) => {
    const h = await open(curlScript, 'ask');
    const runId = await h.send('fetch it');
    const approval = await untilEgress(h, runId);
    // No working sandbox (bwrap/socat missing, restricted namespaces): execute was refused.
    if (!approval) ctx.skip(`execute refused fail-closed: ${await explain(h, runId)}`);
    if (!approval) return;
    expect(h.status(runId)).toBe('waiting_approval');
    const preview = h.core.db.conn
      .prepare("select result_preview from tool_calls where run_id = ? and tool_name = 'shell'")
      .pluck()
      .get(runId) as string;
    expect(preview).toContain(`[blocked hosts: ${blockedHost}]`);
    const full = await h.client.approvals.get({ approvalId: approval.id });
    expect(full.options).toEqual(expect.arrayContaining(['allow-once', 'always-allow', 'deny']));
    await h.client.approvals.answer({ approvalId: approval.id, answer: 'allow-once' });
    await expect.poll(() => h.status(runId), POLL).toBe('completed');
    const granted = h.core.db.conn
      .prepare("select answer from approvals where run_id = ? and kind = 'egress' and target = ?")
      .pluck()
      .get(runId, blockedHost);
    expect(granted).toBe('allow-once');
  });

  it('L09 §5.11: always-allow on an egress approval creates an agent host rule', async (ctx) => {
    const h = await open(curlScript, 'ask');
    const runId = await h.send('fetch it');
    const approval = await untilEgress(h, runId);
    if (!approval) ctx.skip(`execute refused fail-closed: ${await explain(h, runId)}`);
    if (!approval) return;
    const answered = await h.client.approvals.answer({
      approvalId: approval.id,
      answer: 'always-allow',
    });
    expect(answered.value.ruleCreated).toBe(true);
    await expect.poll(() => h.status(runId), POLL).toBe('completed');
    const rules = await h.client.guardrails.rules({});
    expect(JSON.stringify(rules)).toContain(blockedHost);
  });
});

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
    .prepare('select state, answer, resolution_reason from approvals where id = ?')
    .get(id) as { state: string; answer: string | null; resolution_reason: string | null };
}

function callRows(h: Harness, runId: string, tool: string) {
  return h.core.db.conn
    .prepare(
      `select c.step_id, coalesce(c.provider_call_id, c.step_id) as tool_call_id, c.status,
              c.error_code from tool_calls c join steps s on s.id = c.step_id
        where c.run_id = ? and c.tool_name = ? order by s.ord`,
    )
    .all(runId, tool) as {
    step_id: string;
    tool_call_id: string;
    status: string;
    error_code: string | null;
  }[];
}

async function answerFirst(
  h: Harness,
  runId: string,
  answer: 'allow-once' | 'always-allow' | 'deny',
) {
  await explained(h, runId, expect.poll(() => h.status(runId), POLL).toBe('waiting_approval'));
  const [approval] = await h.pending();
  if (!approval) throw new Error('no pending approval');
  const out = await h.client.approvals.answer({ approvalId: approval.id, answer });
  return { approval, ruleCreated: out.value.ruleCreated };
}

describe('approvals on the tool path (L09 §5.8 with L06 rows 9–16)', LIMIT, () => {
  it('L09 §5.8: deny — the call is not executed, the model gets the denial and the run completes', async () => {
    const h = await open(RUN_FIXTURES.writeNeedsApproval, 'ask');
    const runId = await h.send('please write notes');
    await answerFirst(h, runId, 'deny');
    await expect.poll(() => h.status(runId), POLL).toBe('completed');
    expect(existsSync(join(h.outputDir, 'notes.md'))).toBe(false);
    expect(callRows(h, runId, 'write_file')).toMatchObject([
      { status: 'denied', error_code: 'guardrail.denied' },
    ]);
    const second = (await h.calls()).at(-1);
    expect(JSON.stringify(second)).toContain('guardrail.denied');
  });

  it('L09 §5.8.2 item 5: always-allow creates a rule; the next identical call does not ask', async () => {
    const args = { note: 'same' };
    const h = await open(
      {
        turns: [
          turn([call('fixture_write', args)]),
          turn([call('fixture_write', args)], { toolResultFor: 'fixture_write' }),
          turn([{ text: 'Both written.' }], { toolResultFor: 'fixture_write' }),
        ],
      },
      'ask',
    );
    const runId = await h.send('write twice');
    const first = await answerFirst(h, runId, 'always-allow');
    expect(first.ruleCreated).toBe(true);
    await expect.poll(() => h.status(runId), POLL).toBe('completed');
    expect(callRows(h, runId, 'fixture_write').map((c) => c.status)).toEqual(['done', 'done']);
    const asked = h.core.db.conn
      .prepare("select count(*) from approvals where run_id = ? and kind = 'tool'")
      .pluck()
      .get(runId);
    expect(asked).toBe(1);
  });

  it('L09 AC 17: a steer while an approval is pending supersedes it; the run answers the steer', async () => {
    const h = await open(
      {
        turns: [
          turn([call('write_file', { path: 'steer.md', content: 'x' })]),
          turn([{ text: 'OK, I will not write it.' }], { lastUserIncludes: 'never mind' }),
        ],
      },
      'ask',
    );
    const runId = await h.send('write steer.md');
    await expect.poll(() => h.status(runId), POLL).toBe('waiting_approval');
    const [approval] = await h.pending();
    if (!approval) throw new Error('no approval');
    await h.send('never mind, do not write it', 'steer');
    await expect.poll(() => approvalRow(h, approval.id).state, POLL).toBe('cancelled');
    expect(approvalRow(h, approval.id).resolution_reason).toBe('superseded');
    await expect.poll(() => h.status(runId), POLL).toBe('completed');
    expect(existsSync(join(h.outputDir, 'steer.md'))).toBe(false);
    expect(agentText(h, runId)).toContain('OK, I will not write it.');
  });

  it('L09 AC 4 (visibility half): in `plan` mode the model is not offered write or execute tools', async () => {
    const h = await open(RUN_FIXTURES.textReply, 'plan');
    const runId = await h.send('plan something');
    await expect.poll(() => h.status(runId), POLL).toBe('completed');
    const request = (await h.calls()).at(-1) as { tools?: { name: string }[] } | undefined;
    const names = (request?.tools ?? []).map((t) => t.name);
    expect(names).toContain('read_file');
    // `shell` stays: a read-only command line is a `read` call (its listed classes include read).
    for (const hidden of ['write_file', 'edit_file', 'fixture_write', 'fixture_execute'])
      expect(names).not.toContain(hidden);
  });
});

describe('outcome unknown (L06 rows 6a, 12; AC 20, 50; L09 AC 47)', LIMIT, () => {
  const slowSend = turn([call('fixture_send_slow', { to: 'someone@example.com' })]);
  const afterSend = (text: string) => ({
    turns: [slowSend, turn([{ text }], { toolResultFor: 'fixture_send_slow' })],
  });

  async function untilSending(h: Harness, runId: string) {
    await answerFirst(h, runId, 'allow-once');
    await expect
      .poll(() => callRows(h, runId, 'fixture_send_slow')[0]?.status, POLL)
      .toBe('running');
    // L06 AC 20: `tool.started` is committed before the executor runs.
    const started = h.core.db.conn
      .prepare("select count(*) from session_events where run_id = ? and type = 'tool.started'")
      .pluck()
      .get(runId);
    expect(started).toBe(1);
  }

  async function untilUnknown(h: Harness, runId: string) {
    await untilSending(h, runId);
    h.clock.advance(30_000);
    await expect
      .poll(() => callRows(h, runId, 'fixture_send_slow')[0]?.status, POLL)
      .toBe('unknown');
    await expect.poll(() => h.status(runId), POLL).toBe('waiting_approval');
    const unknown = (await h.pending()).find((a) => a.kind === 'outcome_unknown');
    if (!unknown) throw new Error('no outcome_unknown approval');
    return unknown;
  }

  async function expectDispatched(h: Harness, runId: string) {
    // A dispatch after Stop or Resume starts with a zero-delay scheduler pass on the Core clock.
    await expect
      .poll(() => {
        h.clock.advance(0);
        return h.status(runId);
      }, POLL)
      .toBe('completed');
  }

  async function expectSendHistory(h: Harness, runId: string, result: string) {
    const [row] = callRows(h, runId, 'fixture_send_slow');
    if (!row) throw new Error('missing send call');
    const prompt = (await h.calls()).at(-1)?.['prompt'] as { role: string; content: unknown }[];
    const pair = prompt.filter((m) => m.role === 'assistant' || m.role === 'tool');
    const call = { toolName: 'fixture_send_slow', toolCallId: row.tool_call_id };
    expect(pair.filter((m) => m.role === 'tool')).toHaveLength(1);
    const resultIndex = pair.findIndex((m) => m.role === 'tool');
    expect(pair[resultIndex - 1]).toMatchObject({
      role: 'assistant',
      content: expect.arrayContaining([expect.objectContaining({ type: 'tool-call', ...call })]),
    });
    expect(pair[resultIndex]).toMatchObject({
      role: 'tool',
      content: [{ type: 'tool-result', ...call, output: { type: 'text', value: result } }],
    });
  }

  it('L06 AC 70: Stop leaves an unknown send paired in queued history and only permits happened or skip', async () => {
    const h = await open({
      turns: [
        slowSend,
        turn([{ text: 'Waiting for confirmation.' }], { lastUserIncludes: 'while uncertain' }),
        turn([{ text: 'Skipping.' }], { lastUserIncludes: 'after confirmation' }),
      ],
    });
    const runId = await h.send('send it');
    await untilSending(h, runId);
    const queued = await h.send('check while uncertain');
    expect(h.status(queued)).toBe('queued');
    await h.client.runs.stop({ runId });
    await expect.poll(() => h.status(runId), POLL).toBe('cancelled');
    await expectDispatched(h, queued);
    expect(callRows(h, runId, 'fixture_send_slow')).toMatchObject([{ status: 'unknown' }]);
    await expectSendHistory(
      h,
      runId,
      'outcome unknown: the user has not confirmed whether this happened; do not repeat it',
    );
    const [unknown] = await h.pending();
    if (!unknown) throw new Error('no pending outcome for the cancelled run');
    const approvalId = unknown.id;
    expect(await h.client.approvals.get({ approvalId })).toMatchObject({
      kind: 'outcome_unknown',
      runId,
      options: ['happened', 'skip'],
    });
    await expect(
      h.client.approvals.answer({ approvalId, answer: 'run_again' }),
    ).rejects.toMatchObject({
      code: 'approval.invalid_answer',
    });
    await h.client.approvals.answer({ approvalId, answer: 'skip' });
    const after = await h.send('check after confirmation');
    await expectDispatched(h, after);
    await expectSendHistory(
      h,
      runId,
      'the user confirmed this did not happen and chose to skip it; do not repeat it',
    );
    expect(h.status(runId)).toBe('cancelled');
    expect(callRows(h, runId, 'fixture_send_slow')).toHaveLength(1);
  });

  it('L06 AC 64 row 19b: a paused send can be skipped while killed and resumes only on request', async () => {
    const other = await open(RUN_FIXTURES.writeNeedsApproval);
    const otherRun = await other.send('please write notes');
    await expect.poll(() => other.status(otherRun), POLL).toBe('waiting_approval');
    const [tool] = await other.pending();
    if (!tool || tool.kind !== 'tool') throw new Error('no pending tool approval');

    const h = await open(afterSend('Skipped.'));
    const runId = await h.send('send it');
    await untilSending(h, runId);
    await h.client.guardrails.engageKillSwitch({});
    try {
      await expect.poll(() => h.status(runId), POLL).toBe('paused');
      await expect
        .poll(() => callRows(h, runId, 'fixture_send_slow')[0]?.status, POLL)
        .toBe('unknown');
      expect(approvalRow(other, tool.id)).toMatchObject({
        state: 'cancelled',
        resolution_reason: 'kill_switch',
      });
      const [unknown] = await h.pending();
      if (!unknown) throw new Error('no pending outcome after the kill switch');
      expect(unknown).toMatchObject({ kind: 'outcome_unknown', runId });
      await h.client.approvals.answer({ approvalId: unknown.id, answer: 'skip' });
      expect(h.status(runId)).toBe('paused');
      await expect(h.client.runs.resume({ runId })).rejects.toMatchObject({
        code: 'guardrail.killed',
      });
    } finally {
      await h.client.guardrails.releaseKillSwitch({ confirm: true });
      await other.client.runs.stop({ runId: otherRun });
    }
    expect(h.status(runId)).toBe('paused');
    await h.client.runs.resume({ runId });
    await expectDispatched(h, runId);
    expect(agentText(h, runId)).toContain('Skipped.');
    expect(callRows(h, runId, 'fixture_send_slow')).toHaveLength(1);
  });

  it('L06 AC 50: a remote-effect call past its timeout asks; `happened` resumes with a synthetic success', async () => {
    const h = await open(afterSend('The message went out.'), 'ask');
    const runId = await h.send('send it');
    const unknown = await untilUnknown(h, runId);
    await h.client.approvals.answer({ approvalId: unknown.id, answer: 'happened' });
    await expect.poll(() => h.status(runId), POLL).toBe('completed');
    expect(agentText(h, runId)).toContain('The message went out.');
  });

  it('L09 AC 47 / L06 row 12: `run_again` runs the call exactly once more', async () => {
    const h = await open(afterSend('The message went out.'), 'ask');
    const runId = await h.send('send it');
    const unknown = await untilUnknown(h, runId);
    const [row] = callRows(h, runId, 'fixture_send_slow');
    await h.client.approvals.answer({ approvalId: unknown.id, answer: 'run_again' });
    await expect.poll(() => callRows(h, runId, 'fixture_send_slow')[0]?.status, POLL).toBe('done');
    await expect.poll(() => h.status(runId), POLL).toBe('completed');
    const starts = h.core.db.conn
      .prepare("select count(*) from session_events where step_id = ? and type = 'tool.started'")
      .pluck()
      .get(row?.step_id);
    expect(starts).toBe(2);
    expect(callRows(h, runId, 'fixture_send_slow')).toHaveLength(1);
  });
});

describe(
  'stop and the kill switch end a running shell (L06 AC 9, L09 AC 32 shell half)',
  LIMIT,
  () => {
    const readyFile = 'shell-ready.txt';
    const sleepCommand =
      process.platform === 'linux'
        ? `sleep 600 & echo started > ${readyFile}; wait`
        : 'echo started; sleep 600';
    const sleepScript = {
      turns: [
        turn([call('shell', { command: sleepCommand })]),
        turn([{ text: 'unused' }], { toolResultFor: 'shell' }),
      ],
    } satisfies FakeScriptInput;

    function alive(pid: number): boolean {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    }

    const livePid = (h: Harness, runId: string) =>
      h.core.db.conn
        .prepare('select pid from processes where run_id = ? and ended_at is null')
        .pluck()
        .get(runId) as number | undefined;

    /**
     * The pid of the call's live process, or `null` when the call was refused fail-closed (no
     * working sandbox). On Linux, the supervisor has a PID before the payload runs.
     * The shell writes its marker after launching the child that the stop must reach.
     */
    async function runningShell(h: Harness, runId: string) {
      await answerFirst(h, runId, 'allow-once');
      const ended = () =>
        /done|denied|failed|cancelled/.test(callRows(h, runId, 'shell')[0]?.status ?? '');
      const startedPid = () => {
        if (process.platform === 'linux' && !existsSync(join(h.outputDir, readyFile)))
          return undefined;
        return livePid(h, runId);
      };
      await explained(
        h,
        runId,
        expect.poll(() => startedPid() !== undefined || ended(), { timeout: 15_000 }).toBe(true),
      );
      const pid = startedPid();
      if (pid !== undefined) return pid;
      const [row] = callRows(h, runId, 'shell');
      if (row?.error_code === 'guardrail.denied') return null;
      throw new Error(
        `the shell call ended before it could be stopped\n${await explain(h, runId)}`,
      );
    }

    it('L06 AC 9: stop kills the shell process group and leaves the run cancelled', async (ctx) => {
      const h = await open(sleepScript, 'ask');
      const runId = await h.send('sleep');
      const pid = await runningShell(h, runId);
      if (pid === null) {
        sandboxOrSkip(false, ctx, `execute refused fail-closed: ${await explain(h, runId)}`);
        return;
      }
      expect(alive(pid)).toBe(true);
      await h.client.runs.stop({ runId });
      await explained(h, runId, expect.poll(() => h.status(runId), POLL).toBe('cancelled'));
      h.clock.advance(3_000);
      await explained(h, runId, expect.poll(() => alive(pid), { timeout: 5_000 }).toBe(false));
      // The call concludes once its process is gone, at the latest when the 5 s abort grace ends
      // (adv-m3 tools #10).
      h.clock.advance(5_000);
      await expect.poll(() => callRows(h, runId, 'shell')[0]?.status, POLL).toBe('cancelled');
      await explained(h, runId, expect.poll(() => livePid(h, runId), POLL).toBeUndefined());
    });

    it('L08 §4.2, §5.6: the requested background lifetime outlasts the run and terminates the process', async (ctx) => {
      const timeout = 30_000;
      const command = process.platform === 'win32' ? 'Start-Sleep -Seconds 120' : 'sleep 120';
      const h = await open({
        turns: [
          turn([call('shell', { command, background: true, timeout_ms: timeout })]),
          turn([{ text: 'Started.' }], { toolResultFor: 'shell' }),
        ],
      });
      const local = (await h.client.guardrails.state({})).sandbox.find(
        (target) => target.target === 'local',
      );
      sandboxOrSkip(local?.status === 'active', ctx, 'background job needs a working sandbox');
      const runId = await h.send('start a background job');
      await expect.poll(() => h.status(runId), POLL).toMatch(/^(waiting_approval|completed)$/);
      if (h.status(runId) === 'waiting_approval') await answerFirst(h, runId, 'allow-once');
      await explained(h, runId, expect.poll(() => h.status(runId), POLL).toBe('completed'));
      const { sessionId } = await h.client.runs.get({ id: runId });
      const [job] = (await h.client.shellJobs.list({ sessionId })).items;
      if (!job) throw new Error('expected the completed run to leave a job');
      const live = () =>
        h.core.db.conn
          .prepare('select pid from shell_jobs where id = ? and ended_at is null')
          .pluck()
          .get(job.id) as number | undefined;
      try {
        const pid = live();
        if (!pid) throw new Error('expected the background job to have a pid');
        h.clock.advance(timeout - 1);
        expect(alive(pid)).toBe(true);
        h.clock.advance(1);
        h.clock.advance(3_000);
        await expect.poll(live, POLL).toBeUndefined();
        expect(alive(pid)).toBe(false);
        expect((await h.client.shellJobs.list({ sessionId })).items).toMatchObject([
          { id: job.id, status: 'killed' },
        ]);
      } finally {
        await h.client.shellJobs.kill({ jobId: job.id });
      }
    });

    it('L09 AC 32 (shell half): engaging the kill switch kills a running shell', async (ctx) => {
      const h = await open(sleepScript, 'ask');
      const runId = await h.send('sleep');
      const pid = await runningShell(h, runId);
      if (pid === null) {
        sandboxOrSkip(false, ctx, `execute refused fail-closed: ${await explain(h, runId)}`);
        return;
      }
      await h.client.guardrails.engageKillSwitch({});
      try {
        h.clock.advance(3_000);
        await explained(h, runId, expect.poll(() => alive(pid), { timeout: 5_000 }).toBe(false));
        await explained(h, runId, expect.poll(() => h.status(runId), POLL).toBe('paused'));
        await explained(h, runId, expect.poll(() => livePid(h, runId), POLL).toBeUndefined());
        await explained(
          h,
          runId,
          expect.poll(() => callRows(h, runId, 'shell')[0]?.status, POLL).toBe('cancelled'),
        );
      } finally {
        await h.client.guardrails.releaseKillSwitch({ confirm: true });
      }
    });
  },
);

/** Three lines, one per write: `printf` on POSIX shells, the pipeline form in PowerShell. */
const LIVE_LINES =
  process.platform === 'win32'
    ? "'one','two','three' | ForEach-Object { \"live-$_\" }"
    : "printf 'live-%s\\n' one two three";

describe('live tool output on sessions.events (L08 §3.4, L06 §3.3)', LIMIT, () => {
  it('a running shell call streams `tool.output` items, in order, never persisted', async (ctx) => {
    const h = await open(
      {
        turns: [
          turn([call('shell', { command: LIVE_LINES })]),
          turn([{ text: 'Printed.' }], { toolResultFor: 'shell' }),
        ],
      },
      'ask',
    );
    const items: { kind: string; stepId?: string; offset?: number; text?: string }[] = [];
    const ac = new AbortController();
    const stream = await h.client.sessions.events(
      { conversationId: h.dm.id },
      { signal: ac.signal },
    );
    const reading = (async () => {
      try {
        for await (const item of stream) items.push(item);
      } catch {
        // aborted
      }
    })();
    const runId = await h.send('print some lines');
    await expect
      .poll(() => ['waiting_approval', 'completed'].includes(h.status(runId) ?? ''), POLL)
      .toBe(true);
    const [asked] = await h.pending();
    if (asked) await h.client.approvals.answer({ approvalId: asked.id, answer: 'allow-once' });
    await explained(h, runId, expect.poll(() => h.status(runId), POLL).toBe('completed'));
    const [row] = callRows(h, runId, 'shell');
    if (row?.error_code === 'guardrail.denied') {
      ac.abort();
      await reading;
      ctx.skip(`execute refused fail-closed: ${await explain(h, runId)}`);
      return;
    }
    expect(row?.status, await explain(h, runId)).toBe('done');
    if (!row) return;
    await expect
      .poll(() =>
        items
          .filter((i) => i.kind === 'tool.output')
          .map((i) => i.text ?? '')
          .join(''),
      )
      .toContain('live-three');
    ac.abort();
    await reading;
    const outputs = items.filter((i) => i.kind === 'tool.output');
    expect(outputs.every((i) => i.stepId === row.step_id)).toBe(true);
    let expected = 0;
    for (const item of outputs) {
      expect(item.offset).toBe(expected);
      expected += item.text?.length ?? 0;
    }
    const persisted = h.core.db.conn
      .prepare("select count(*) from session_events where type like 'tool.output%'")
      .pluck()
      .get();
    expect(persisted).toBe(0);
  });
});

describe('preimage checkpoints of file tools (L06 §2.6, §5.13; AC 21, 22)', LIMIT, () => {
  const write = (path: string, content: string) => call('write_file', { path, content });
  const script = {
    turns: [
      // Run 1 (the rewind target): reads b.txt, creates a.txt, changes b.txt.
      turn([call('read_file', { path: 'b.txt' })]),
      turn([write('a.txt', 'A1'), write('b.txt', 'B1')], { toolResultFor: 'read_file' }),
      turn([{ text: 'Run one done.' }], { toolResultFor: 'write_file' }),
      // Run 2 (later): changes both again.
      turn([write('a.txt', 'A2'), write('b.txt', 'B2')]),
      turn([{ text: 'Run two done.' }], { toolResultFor: 'write_file' }),
    ],
  } satisfies FakeScriptInput;

  async function twoRuns() {
    const h = await open(script, 'auto-edit');
    const file = (name: string) => join(h.outputDir, name);
    mkdirSync(h.outputDir, { recursive: true });
    writeFileSync(file('b.txt'), 'B0');
    const first = await h.client.sessions.send({
      conversationId: h.dm.id,
      text: 'run one',
      uploadIds: [],
      delivery: 'queue',
    });
    await expect.poll(() => h.status(first.value.runId), POLL).toBe('completed');
    const second = await h.send('run two');
    await expect.poll(() => h.status(second), POLL).toBe('completed');
    expect(readFileSync(file('a.txt'), 'utf8')).toBe('A2');
    expect(readFileSync(file('b.txt'), 'utf8')).toBe('B2');
    return { h, file, target: first.value.messageId };
  }

  it('L06 AC 21 (preimage): restore returns both files to before the target run; a user file stays', async () => {
    const { h, file, target } = await twoRuns();
    writeFileSync(file('c.txt'), 'C, the user`s own');
    const out = await h.client.sessions.rewind({
      conversationId: h.dm.id,
      toMessageId: target,
      files: 'restore',
    });
    expect([...out.value.restoredPaths].sort()).toEqual([file('a.txt'), file('b.txt')].sort());
    expect(existsSync(file('a.txt'))).toBe(false);
    expect(readFileSync(file('b.txt'), 'utf8')).toBe('B0');
    expect(readFileSync(file('c.txt'), 'utf8')).toBe('C, the user`s own');
    // The preimage is a blob owned by the run (`file_preimage`).
    const owners = h.core.db.conn
      .prepare("select count(*) from blob_refs where owner_kind = 'file_preimage'")
      .pluck()
      .get() as number;
    expect(owners).toBeGreaterThan(0);
  });

  it('L06 AC 28 and 46: search after clear opens the original message with both neighbours', async () => {
    const { h } = await twoRuns();
    const conversationId = h.dm.id;
    const { items, asOf } = await h.client.messages.list({ conversationId, limit: 50 });
    const target = items.findLast((row) => row.author.kind === 'user');
    if (!target) throw new Error('missing second input');
    await h.client.sessions.clear({ conversationId });
    const hits = await h.client.messages.search({ conversationId, q: 'run two' });
    expect(hits.items.map((row) => row.messageId)).toContain(target.id);
    const around = await h.client.messages.around({
      conversationId,
      messageId: target.id,
      before: 1,
      after: 1,
    });
    const index = items.indexOf(target);
    expect(around.items.map((row) => row.id)).toEqual(
      items.slice(index - 1, index + 2).map((row) => row.id),
    );
    expect(around.items).toHaveLength(3);
    const previous = await h.client.messages.list({
      conversationId,
      sessionId: asOf.sessionId,
      limit: 50,
    });
    expect(previous.items).toEqual(items);
    expect((await h.client.messages.list({ conversationId, limit: 50 })).items).toEqual([]);
  });

  it('L06 AC 24 and 71: a second rewind keeps the skipped predecessor and its parent distinct', async () => {
    const { h, target } = await twoRuns();
    const conversationId = h.dm.id;
    const page = await h.client.messages.list({ conversationId, limit: 50 });
    const second = page.items.findLast((row) => row.author.kind === 'user');
    if (!second) throw new Error('missing second input');
    const firstRewind = await h.client.sessions.rewind({
      conversationId,
      toMessageId: second.id,
      files: 'keep',
    });
    const next = await h.client.sessions.rewind({
      conversationId,
      toMessageId: target,
      files: 'keep',
    });
    const { value: cleared } = await h.client.sessions.clear({ conversationId });
    const sessions = await h.client.sessions.list({ conversationId });
    expect(sessions).toHaveLength(4);
    expect(sessions[0]).not.toHaveProperty('predecessorSessionId');
    expect(sessions[1]).toMatchObject({
      parentSessionId: page.asOf.sessionId,
      predecessorSessionId: page.asOf.sessionId,
    });
    expect(sessions[2]).toMatchObject({
      id: next.value.sessionId,
      parentSessionId: page.asOf.sessionId,
      predecessorSessionId: firstRewind.value.sessionId,
    });
    expect(sessions[3]).toMatchObject({
      id: cleared.sessionId,
      predecessorSessionId: next.value.sessionId,
    });
    expect(sessions[3]).not.toHaveProperty('parentSessionId');
    const old = await h.client.messages.list({
      conversationId,
      sessionId: page.asOf.sessionId,
      limit: 50,
    });
    expect(old.items.map((row) => row.id)).toEqual(page.items.map((row) => row.id));
    expect((await h.client.messages.list({ conversationId, limit: 50 })).items).toEqual([]);
  });

  async function conflictReview(run: Promise<unknown>) {
    const error = await run.then(() => undefined, toKodaError);
    expect(error?.code).toBe('rewind.conflict');
    const { digest, count, paths, shown } = error?.messageRef.params ?? {};
    if (typeof digest !== 'string' || typeof paths !== 'string')
      throw new Error('Missing checkpoint review');
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    return { digest, count, paths, shown };
  }

  it('L06 AC 22: changing even an unlisted conflict requires another confirmation', async ({
    signal,
  }) => {
    const names = Array.from(
      { length: 21 },
      (_, index) => `notes-${String(index).padStart(2, '0')}.txt`,
    );
    const writes = names.map((name) => write(name, 'file tool'));
    const h = await open(
      {
        turns: [
          turn(writes.slice(0, 7)),
          turn(writes.slice(7, 14), { toolResultFor: 'write_file' }),
          turn(writes.slice(14), { toolResultFor: 'write_file' }),
          turn([{ text: 'All done.' }], { toolResultFor: 'write_file' }),
        ],
      },
      'auto-edit',
    );
    const { value } = await h.client.sessions.send({
      conversationId: h.dm.id,
      text: 'write the notes',
      uploadIds: [],
      delivery: 'queue',
    });
    expect(await terminalRun(h.core, value.runId, signal)).toBe('completed');
    const paths = names.map((name) => join(h.outputDir, name));
    for (const path of paths) {
      expect(readFileSync(path, 'utf8')).toBe('file tool');
      writeFileSync(path, 'local change');
    }
    const input = {
      conversationId: h.dm.id,
      toMessageId: value.messageId,
      files: 'restore' as const,
    };
    const review = await conflictReview(h.client.sessions.rewind(input));
    expect(review.count).toBe(21);
    expect(review.shown).toBe(20);
    expect(review.paths.split('\n')).toEqual(paths.slice(0, 20));
    const last = join(h.outputDir, 'notes-20.txt');
    writeFileSync(last, 'changed during confirmation');
    const current = await conflictReview(
      h.client.sessions.rewind({
        ...input,
        force: true,
        expectedConflictDigest: review.digest,
      }),
    );
    expect(current.digest).not.toBe(review.digest);
    expect(current.paths).toBe(review.paths);
    expect(paths.every(existsSync)).toBe(true);
    expect(readFileSync(last, 'utf8')).toBe('changed during confirmation');
    await h.client.sessions.rewind({
      ...input,
      force: true,
      expectedConflictDigest: current.digest,
    });
    expect(paths.some(existsSync)).toBe(false);
    const page = await h.client.messages.list({ conversationId: h.dm.id, limit: 50 });
    expect(page.items.find((row) => row.id === value.messageId)?.branch).toBe('rewound');
    expect(page.items.some((row) => row.author.kind === 'agent' && row.branch === 'rewound')).toBe(
      true,
    );
  });

  it('L06 AC 22 (preimage): a user edit after the last run is a conflict; `force` restores', async () => {
    const { h, file, target } = await twoRuns();
    writeFileSync(file('b.txt'), 'B, edited by the user');
    await expect(
      h.client.sessions.rewind({
        conversationId: h.dm.id,
        toMessageId: target,
        files: 'restore',
      }),
    ).rejects.toMatchObject({ code: 'rewind.conflict' });
    expect(readFileSync(file('b.txt'), 'utf8')).toBe('B, edited by the user');
    await h.client.sessions.rewind({
      conversationId: h.dm.id,
      toMessageId: target,
      files: 'restore',
      force: true,
    });
    expect(readFileSync(file('b.txt'), 'utf8')).toBe('B0');
    expect(existsSync(file('a.txt'))).toBe(false);
  });
});

describe('request_secret in a run (L08 §5.10, L03 §5.4, AC 8)', LIMIT, () => {
  const CANARY = 'koda-canary-9f8e7d6c5b4a39281706';

  it('shows the Secure Form block; the run only ever sees `{ secret_ref }`; the value is nowhere', async () => {
    const h = await open(
      {
        turns: [
          turn([
            call('request_secret', {
              name: 'Weather API key',
              purpose: 'To read the forecast.',
              host: 'api.weather.example',
            }),
          ]),
          turn([{ text: 'Thanks, I have the key reference.' }], {
            toolResultFor: 'request_secret',
          }),
        ],
      },
      'ask',
    );
    const runId = await h.send('get the forecast');
    const formBlock = () => {
      const rows = h.core.db.conn
        .prepare("select blocks from messages where run_id = ? and author_kind = 'agent'")
        .pluck()
        .all(runId) as string[];
      for (const row of rows) {
        const blocks = JSON.parse(row) as { type: string; id?: string; targetOrigin?: string }[];
        const form = blocks.find((b) => b.type === 'form');
        if (form) return form;
      }
      return undefined;
    };
    await expect.poll(() => formBlock()?.id, POLL).toMatch(/^sfm_/);
    const form = formBlock();
    expect(form?.targetOrigin).toBe('https://api.weather.example');
    await h.client.secrets.submitRequested({
      requestId: form?.id as `sfm_${string}`,
      value: CANARY,
    });
    await expect.poll(() => h.status(runId), POLL).toBe('completed');
    const calls = await h.calls();
    const toModel = JSON.stringify(calls.at(-1));
    expect(toModel).toContain('secret://');
    // The canary scan (L28 I2): events, messages, tool calls, approvals, logs, model requests.
    const db = h.core.db.conn;
    const dumps = [
      ...(db.prepare('select payload from session_events').pluck().all() as string[]),
      ...(db.prepare('select payload from events').pluck().all() as string[]),
      ...(db.prepare('select blocks from messages').pluck().all() as string[]),
      ...(db.prepare('select text from messages').pluck().all() as string[]),
      JSON.stringify(db.prepare('select * from tool_calls').all()),
      JSON.stringify(db.prepare('select * from approvals').all()),
      JSON.stringify(shared?.t.sink.records ?? []),
      JSON.stringify(calls),
    ];
    for (const dump of dumps) expect(dump).not.toContain(CANARY);
  });
});

describe('U tools in the registry (L08 §5.10 web and UI groups)', LIMIT, () => {
  it('web_fetch, render_block and request_secret reach the model; web_search is registered but not exposed (R109)', async () => {
    const h = await open(RUN_FIXTURES.textReply, 'ask');
    const listed = (await nativeDefinitions(h.client)).map((t) => t.name);
    for (const name of ['web_fetch', 'web_search', 'render_block', 'request_secret'])
      expect(listed).toContain(name);
    const runId = await h.send('hello');
    await expect.poll(() => h.status(runId), POLL).toBe('completed');
    const request = (await h.calls()).at(-1) as { tools?: { name: string }[] } | undefined;
    const offered = (request?.tools ?? []).map((t) => t.name);
    for (const name of ['web_fetch', 'render_block', 'request_secret'])
      expect(offered).toContain(name);
    expect(offered).not.toContain('web_search');
  });
});

describe('ledger estimates of a cut stream (L21 §5.8)', LIMIT, () => {
  it('L21 AC 8: a stream stopped before it reported usage writes an estimated row from what it streamed', async () => {
    const h = await open(
      {
        turns: [
          {
            stream: [
              { text: 'A partial answer that is long enough to count several tokens. ' },
              { text: 'never sent', delayMs: 600_000 },
            ],
          },
        ],
      },
      'ask',
    );
    // Watch the live stream for the first text delta, then stop: the call is cut mid-stream.
    const ac = new AbortController();
    const stream = await h.client.sessions.events(
      { conversationId: h.dm.id },
      { signal: ac.signal },
    );
    let deltas = 0;
    const reading = (async () => {
      try {
        for await (const item of stream) if (item.kind === 'delta') deltas += 1;
      } catch {
        // aborted
      }
    })();
    const runId = await h.send('answer slowly');
    // Deltas are coalesced on the Core clock (16 ms frames): move it a frame per poll.
    await expect
      .poll(() => {
        h.clock.advance(20);
        return deltas;
      }, POLL)
      .toBeGreaterThan(0);
    ac.abort();
    await reading;
    await h.client.runs.stop({ runId });
    await expect.poll(() => h.status(runId), POLL).toBe('cancelled');
    const row = () =>
      h.core.db.conn
        .prepare(
          'select status, estimated, estimate_reason, output_tokens from usage_events where run_id = ?',
        )
        .get(runId) as
        | {
            status: string;
            estimated: number;
            estimate_reason: string | null;
            output_tokens: number;
          }
        | undefined;
    await expect.poll(() => row()?.status, POLL).toBe('aborted');
    expect(row()).toMatchObject({ estimated: 1, estimate_reason: 'aborted' });
    expect(row()?.output_tokens).toBeGreaterThan(0);
  });
});

describe('the conversation title (L04 §5.8, R97)', LIMIT, () => {
  it('L06 AC 73 (local half): a local-model agent`s channel is titled without any other connection', async () => {
    const h = await open(
      {
        strict: false,
        turns: [
          turn([{ text: 'Sure, here is the forecast.' }], { lastUserIncludes: 'forecast' }),
          turn([{ text: 'Weather forecast chat' }]),
        ],
      },
      'ask',
    );
    // Channels arrive with L19 (M7); the title rule skips DMs, so the test turns the DM into one.
    const channel = h.dm;
    h.core.db.write((tx) =>
      tx.conn
        .prepare("update conversations set kind = 'channel', title_source = 'derived' where id = ?")
        .run(channel.id),
    );
    const sent = await h.client.sessions.send({
      conversationId: channel.id,
      text: 'what is the forecast for tomorrow?',
      uploadIds: [],
      delivery: 'queue',
    });
    await expect.poll(() => h.status(sent.value.runId), POLL).toBe('completed');
    const titleSource = () =>
      h.core.db.conn
        .prepare('select title_source from conversations where id = ?')
        .pluck()
        .get(channel.id);
    await expect.poll(titleSource, POLL).toBe('auto');
    // Every model call of this conversation, the title's included, went to the agent's own
    // local connection: a local-model agent never reaches a cloud model for a role call.
    const providers = h.core.db.conn
      .prepare('select distinct provider_id from usage_events where conversation_id = ?')
      .pluck()
      .all(channel.id);
    expect(providers).toEqual([h.model.providerId]);
  });
});

describe('calibration from reported usage (L07 §5.3)', LIMIT, () => {
  it('L07 AC 6 end to end: each reported call moves the ratio by the EMA rule, within 0.5–2.0', async () => {
    const h = await open(
      {
        turns: [
          { stream: [{ text: 'one' }], usage: { input: 3_000_000, output: 1 } },
          { stream: [{ text: 'two' }], usage: { input: 1, output: 1 } },
        ],
      },
      'ask',
    );
    const slug = h.core.db.conn
      .prepare('select slug from models where id = ?')
      .pluck()
      .get(h.model.modelId) as string;
    const ratio = () =>
      h.core.db.conn
        .prepare('select ratio, samples from token_calibration where model_slug = ?')
        .get(slug) as { ratio: number; samples: number } | undefined;
    const before = ratio();
    const first = await h.send('first');
    await expect.poll(() => h.status(first), POLL).toBe('completed');
    const high = ratio();
    expect(high?.samples).toBe((before?.samples ?? 0) + 1);
    // A report far above the estimate raises the ratio, capped at 2.0.
    expect(high?.ratio).toBeGreaterThan(before?.ratio ?? 1);
    expect(high?.ratio).toBeLessThanOrEqual(2);
    const second = await h.send('second');
    await expect.poll(() => h.status(second), POLL).toBe('completed');
    const low = ratio();
    expect(low?.samples).toBe((high?.samples ?? 0) + 1);
    expect(low?.ratio).toBeLessThan(high?.ratio ?? 0);
    expect(low?.ratio).toBeGreaterThanOrEqual(0.5);
  });
});

describe(
  'four concurrent streams (L06 §5.15, AC 32 as a bounded benchmark)',
  { timeout: 60_000 },
  () => {
    it('L06 AC 32: 4 streams on the fake clock — p95 token-to-frame ≤ 80 ms on the fake clock, no frame amplification, text intact', async () => {
      const TOKEN_MS = 20; // 50 tokens/s per stream
      const TOKENS = 60;
      const token = (n: number, i: number) => `s${n.toString()}t${String(i).padStart(2, '0')} `;
      const text = (n: number) => Array.from({ length: TOKENS }, (_, i) => token(n, i)).join('');
      const h = await open(
        {
          turns: [0, 1, 2, 3].map((n) => ({
            when: { lastUserIncludes: `stream ${n.toString()}` },
            stream: [{ text: text(n), chunkSize: token(n, 0).length, tokensPerSecond: 50 }],
            usage: { input: 10, output: TOKENS },
          })),
        },
        'ask',
      );
      const { client } = await core();
      const subs: { conversationId: string; frames: { at: number; text: string }[] }[] = [];
      const ac = new AbortController();
      const readers: Promise<void>[] = [];
      const runs: string[] = [];
      for (const n of [0, 1, 2, 3]) {
        const agent = (await client.agents.create({ form: form_(h.model, 'ask') })).value;
        const dm = (await client.conversations.create({ kind: 'dm', agentIds: [agent.id] })).value;
        const sub = { conversationId: dm.id, frames: [] as { at: number; text: string }[] };
        subs.push(sub);
        const stream = await client.sessions.events(
          { conversationId: dm.id },
          { signal: ac.signal },
        );
        readers.push(
          (async () => {
            try {
              for await (const item of stream)
                if (item.kind === 'delta') sub.frames.push({ at: h.clock.now(), text: item.text });
            } catch {
              // aborted
            }
          })(),
        );
        const sent = await client.sessions.send({
          conversationId: dm.id,
          text: `stream ${n.toString()}`,
          uploadIds: [],
          delivery: 'queue',
        });
        runs.push(sent.value.runId);
      }
      // No token is due during asynchronous dispatch. Freeze time until all four requests
      // reach the player, then advance one common clock for the full 240-token sample.
      await expect
        .poll(async () => (await h.calls()).length, { timeout: 5000, interval: 2 })
        .toBe(4);
      expect(subs.every((sub) => sub.frames.length === 0)).toBe(true);
      const start = h.clock.now();
      const done = () => runs.every((id) => h.status(id) === 'completed');
      await expect
        .poll(
          () => {
            h.clock.advance(4);
            return done();
          },
          { timeout: 50_000, interval: 2 },
        )
        .toBe(true);
      ac.abort();
      await Promise.all(readers);
      const latencies: number[] = [];
      subs.forEach((sub, n) => {
        expect(sub.frames.map((f) => f.text).join('')).toBe(text(n));
        // Frame budget: deltas are merged within the 16 ms window (an event flushes them early),
        // so a stream never gets more frames than it streamed tokens.
        expect(sub.frames.length).toBeLessThanOrEqual(TOKENS);
        // Token-to-frame latency: token i is due at its stream's start + (i + 1) × 20 ms.
        let seen = 0;
        for (const frame of sub.frames) {
          const tokens = frame.text.split(' ').filter((w) => w !== '').length;
          for (let k = 0; k < tokens; k += 1) {
            latencies.push(frame.at - (start + (seen + 1) * TOKEN_MS));
            seen += 1;
          }
        }
      });
      latencies.sort((a, b) => a - b);
      const p95 = latencies[Math.floor(latencies.length * 0.95)] ?? Infinity;
      expect(latencies.length).toBe(4 * TOKENS);
      expect(p95).toBeLessThanOrEqual(80);
    });
  },
);

describe('verified file scopes (N8)', () => {
  it.each(['write', 'read'] as const)(
    'L09 §5.9: enforce the extra folder with %s access through the real file tool',
    async (access) => {
      const { home } = await core();
      const extra = join(home.path, 'Koda', 'extra-' + access);
      mkdirSync(extra, { recursive: true });
      const file = join(extra, 'notes.txt');
      const h = await open(
        {
          turns: [
            turn([call('write_file', { path: file, content: 'approved' })]),
            turn([{ text: 'Finished.' }], { toolResultFor: 'write_file' }),
          ],
        },
        'auto-edit',
      );
      const { id } = h.agent;
      const agent = await h.client.agents.get({ id });
      await h.client.agents.update({
        id,
        rev: agent.rev,
        patch: { storage: { extraDirs: [{ path: extra, access }] } },
      });
      const runId = await h.send('write the file');
      await expect.poll(() => h.status(runId), POLL).toBe('completed');
      expect(existsSync(file)).toBe(access === 'write');
      expect(callRows(h, runId, 'write_file')[0]?.status === 'done').toBe(access === 'write');
    },
  );

  it('L10 AC 26 / N8: the approved tool never follows a replaced output_dir', async () => {
    const { home } = await core();
    const h = await open(RUN_FIXTURES.writeNeedsApproval, 'ask');
    const foreign = join(home.path, 'foreign');
    h.core.db.conn.prepare('update agents set output_dir=? where id=?').run(foreign, h.agent.id);
    const runId = await h.send('write notes');
    await answerFirst(h, runId, 'allow-once');
    await expect.poll(() => h.status(runId), POLL).toBe('completed');
    expect(existsSync(join(foreign, 'notes.md'))).toBe(false);
    const effective = (await h.client.agents.get({ id: h.agent.id })).storage.outputDir;
    expect(readFileSync(join(effective, 'notes.md'), 'utf8')).toBe('# Notes\n');
  });
});
