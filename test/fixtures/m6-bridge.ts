import { PassThrough, Readable } from 'node:stream';
import { mkdir, realpath } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join, relative, isAbsolute } from 'node:path';
import { onTestFinished, vi, expect } from 'vitest';
import * as z from 'zod';
import { defaultRoutes, startFakeProviderServer } from '../fake-provider-http';
import { createLocalWorkspace, rootsGuard } from '../../src/core/workspace';
import { fixture as runtimeFixture } from '../../src/core/runtimes/adapters/fixture';
import { runRuntimeHelper, type ExternalStart, type ExternalTurn } from '../../src/core/runtimes';
import { desktopFixture, turn as modelTurn } from '../../src/core/api/compose/m4-fixture';
import * as runners from '../../src/core/api/compose/runner';
import { createM6Bridge } from '../../src/core/api/compose/m6-bridge';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

export async function liveFixture(
  kind: 'codex' | 'claude-cli' | 'acp' | 'copilot' = 'codex',
  options: {
    via?: 'env' | 'file';
    withoutHelper?: boolean;
    execute?: boolean;
    platform?: NodeJS.Platform;
  } = {},
) {
  const captured = vi.spyOn(runners, 'buildRunner');
  onTestFinished(() => captured.mockRestore());
  const t = await desktop(undefined, options.execute ? process.platform : options.platform);
  const args = captured.mock.calls[0];
  const runner = captured.mock.results[0]?.value;
  captured.mockRestore();
  if (!args || !runner) throw new Error('Missing runner');
  const [k, { m3, secrets }] = args;
  const f = runtimeFixture();
  const { agent, conversationId } = await t.chat();
  await t.load([{ ...modelTurn([{ text: 'done' }]), delayMs: 600_000 }]);
  const {
    value: { runId },
  } = await t.client.sessions.send({
    conversationId,
    text: 'test',
    delivery: 'queue',
    uploadIds: [],
  });
  await t.waitForRun(runId, 'running');
  // The isolated native driver holds the session open while the scripted CLI owns callbacks.
  await expect
    .poll(
      async () => {
        t.clock.advance(0);
        return (await t.calls()).length;
      },
      { timeout: 5000 },
    )
    .toBe(1);
  const { sessionId, cwd } = z
    .object({ sessionId: z.string(), cwd: z.string() })
    .parse(
      t.db
        .prepare(
          'select r.session_id sessionId,a.output_dir cwd from runs r join agents a on r.agent_id=a.id where r.id=?',
        )
        .get(runId),
    );
  t.db.prepare('update runs set runtime=? where id=?').run(kind, runId);
  const inside = relative(t.home, cwd);
  if (inside.startsWith('..') || isAbsolute(inside))
    throw new Error('Expected a disposable fixture workspace');
  await mkdir(cwd, { recursive: true });
  const root = await realpath(cwd);
  const workspace = createLocalWorkspace({
    guard: rootsGuard({ writeRoots: [root], readRoots: [], denylist: [] }),
    trashDir: join(t.home, 'trash'),
    clock: k.clock,
    sandbox: 'active',
    token: k.ids.ulid,
  });
  workspace.spawn = f.spawn;
  const start: ExternalStart = {
    ...f.start,
    installation: kind === 'acp' ? 'grok' : kind,
    sessionId,
    agentId: agent.id,
    cwd: root,
    workspace,
    bridge: null,
  };
  const turn: ExternalTurn = { ...f.turn, runId };
  if (options.execute) expect(k.ports.runtime.platform).toBe(process.platform);
  if (
    options.execute &&
    m3.procs.sandbox.status() !== 'active' &&
    k.ports.runtime.platform !== 'win32'
  ) {
    // Isolated Core only. Exercise both the unacknowledged policy and the normal ask path.
    const policy = m3.guardrails.policy.guardrails;
    const decision = policy.decide({
      runId,
      sessionId,
      agentId: agent.id,
      stepId: k.ids.next('stp'),
      toolName: 'commandExecution',
      args: { command: 'printf fixture' },
      argsDigest: 'd'.repeat(64),
      classes: ['execute'],
      facts: { shell: { line: 'printf fixture', cwd: root, env: [] } },
    });
    expect(decision.reasonCodes).toContain('sandbox_unavailable');
    await t.client.guardrails.setAllowUnsandboxed({ value: true, acknowledge: true });
  }
  const via = options.via ?? 'file';
  f.launch.mediation =
    kind === 'acp'
      ? 'acp'
      : kind === 'claude-cli'
        ? via === 'file'
          ? 'helper'
          : 'http-hook'
        : 'handler';
  const active = vi.fn(
    (s: ExternalStart, u: ExternalTurn, pid: number) =>
      s === start && u === turn && pid === f.peers[0].proc.pid,
  );
  const crossSession = vi.fn();
  const helper = vi.fn((): { command: string; args: string[] } | undefined => ({
    command: 'koda-test',
    args: ['test-entry'],
  }));
  const bridge = createM6Bridge(k, {
    m3,
    runner: () => runner,
    redactor: secrets.redactor,
    adapters: { ...f.deps, clock: k.clock },
    ...(options.withoutHelper ? {} : { helper }),
    tokenVia: () => via,
    active,
    crossSession,
  });
  onTestFinished(async () => {
    try {
      await bridge.close();
    } finally {
      if (t.db.open) t.db.prepare("update runs set runtime='native' where id=?").run(runId);
    }
  });
  const rt = bridge.get(kind);
  async function mcpPeer(name = 'widget', script = 's8-app.mjs', ...args: string[]) {
    const { mcp } = t.client;
    const {
      value: { id, configHash },
    } = await mcp.createServer({
      name,
      transport: 'stdio',
      scope: { kind: 'workspace' },
      launch: { kind: 'binary', command: process.execPath },
      args: [await realpath(join('test/fixtures/mcp-launch', script)), ...args],
      cwd: t.home,
    });
    await mcp.consent({ id, configHash });
    const {
      value: { toolsHash },
    } = await mcp.previewTools({ id });
    await mcp.setEnabled({ id, enabled: true, toolsHash });
    return id;
  }
  const pending = async () => {
    const items = (await t.client.approvals.list({ state: 'pending' })).items;
    return items.find((a) => a.runId === runId);
  };
  async function answer(answer: 'allow-once' | 'deny' = 'allow-once') {
    await vi.waitFor(async () => expect(await pending()).toBeDefined(), { timeout: 5000 });
    const approval = await pending();
    if (!approval) throw new Error('Missing approval');
    await t.client.approvals.answer({ approvalId: approval.id, answer });
    return approval;
  }
  async function answerForm(values: Record<string, string | string[]>) {
    const id = () =>
      t.db
        .prepare("select id from agent_inputs where run_id=? and state='pending'")
        .pluck()
        .get(runId);
    await vi.waitFor(() => expect(id()).toBeTruthy(), { timeout: 5000 });
    await t.client.toolInputs.answer({ requestId: z.string().parse(id()), values });
  }
  const invoke = async (args: string[], msg: unknown) => {
    const stdout = new PassThrough();
    let data = '';
    stdout.on('data', (chunk: Buffer) => {
      data += chunk.toString('utf8');
    });
    const code = await runRuntimeHelper(
      args,
      { stdin: Readable.from([JSON.stringify(msg) + '\n']), stdout },
      {},
      randomBytes,
      k.clock,
    );
    return { code, data };
  };
  return {
    ...f,
    helper,
    t,
    k,
    m3,
    runner,
    bridge,
    rt,
    start,
    turn,
    active,
    crossSession,
    pending,
    mcpPeer,
    invoke,
    answer,
    answerForm,
  };
}

export const list = { jsonrpc: '2.0', method: 'tools/list', id: 1, params: {} };
export const call = (name: string, args: object = {}) => ({
  jsonrpc: '2.0',
  method: 'tools/call',
  id: 2,
  params: { name, arguments: args },
});
/** An action that the person has to allow, with a sandbox or without one. */
export const hire = (name: string) =>
  call('agent_create', {
    agents: [
      {
        name,
        role: 'Writer',
        instructions: 'You write short launch texts. Ask when the audience is not clear.',
      },
    ],
  });

export function config(out: unknown[]) {
  const msg = out
    .map(
      (frame) =>
        z
          .object({
            method: z.enum(['thread/start', 'thread/resume']),
            params: z.object({
              config: z.object({
                mcp_servers: z.strictObject({
                  koda: z.object({ command: z.literal('koda-test'), args: z.array(z.string()) }),
                }),
              }),
            }),
          })
          .safeParse(frame).data,
    )
    .find(Boolean);
  if (!msg) throw new Error('Missing Koda helper configuration');
  const [entry, ...args] = msg.params.config.mcp_servers.koda.args;
  if (entry !== 'test-entry') throw new Error('Missing helper prefix');
  return args;
}
