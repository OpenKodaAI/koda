import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import * as z from 'zod';
import { liveFixture, config, list, call } from '../../../../test/fixtures/m6-bridge';

const inspect = 'mcp__widget__inspect';
const save = 'mcp__widget__save';
it('L15 AC 15: relay a signed tool to the stdio fixture once through the normal approval pipeline', async () => {
  const {
    t,
    rt,
    start,
    turn,
    mcpPeer,
    invoke,
    peers: [peer],
    answer,
    spawn,
  } = await liveFixture('codex', { execute: true });
  await mcpPeer();
  const h = await rt.start(start);
  const args = config(peer.out);
  const startup = await invoke(args, list);
  expect(startup.data).toContain(inspect);
  expect(startup.data).not.toContain(save);
  expect(JSON.stringify(peer.out)).not.toContain('s8-app.mjs');
  expect(Object.keys(spawn.mock.calls[0]?.[1].env ?? {})).toEqual([]);
  await rt.send(h, turn);
  expect((await invoke(args, call(save))).data).toContain('"isError":true');
  const pending = invoke(args, call(inspect));
  const approval = await answer();
  const result = await pending;
  expect(result.code).toBe(0);
  expect(result.data).toContain('Widget fallback');
  expect(result.data).not.toContain('ui://widget');
  expect(
    t.db
      .prepare('select executor,status,tool_name,approval_id from tool_calls where run_id=?')
      .all(turn.runId),
  ).toEqual([{ executor: 'koda', status: 'done', tool_name: inspect, approval_id: approval.id }]);
  expect(await readFile(join(t.home, 'widget.trace'), 'utf8')).toBe('inspect\n');
  await t.client.tools.setOverride({ name: inspect, enabled: false });
  expect((await invoke(args, list)).data).not.toContain(inspect);
  expect((await invoke(args, call(inspect))).data).toContain('"isError":true');
  expect(await readFile(join(t.home, 'widget.trace'), 'utf8')).toBe('inspect\n');
});

it('L15 AC 15: a withdrawn definition closes a pending CLI call and cannot dispatch later', async () => {
  const {
    t,
    rt,
    start,
    turn,
    mcpPeer,
    invoke,
    peers: [peer],
    pending,
  } = await liveFixture('codex', { execute: true });
  await mcpPeer();
  const h = await rt.start(start);
  const args = config(peer.out);
  await rt.send(h, turn);
  const action = invoke(args, call(inspect));
  await vi.waitFor(async () => expect(await pending()).toBeDefined());
  await t.client.tools.setOverride({ name: inspect, enabled: false });
  expect((await action).data).toContain('"isError":true');
  expect(await pending()).toBeUndefined();
  await expect(readFile(join(t.home, 'widget.trace'))).rejects.toMatchObject({ code: 'ENOENT' });
});

async function booking() {
  const f = await liveFixture('codex', { execute: true });
  const server = await f.mcpPeer('booking', 's8-elicitation.mjs', 'form');
  const h = await f.rt.start(f.start);
  const [peer] = f.peers;
  const args = config(peer.out);
  await f.rt.send(h, f.turn);
  const { client, db } = f.t;
  const run = async () => (await client.runs.get({ id: f.turn.runId })).state;
  const form = async () => {
    const open = db.prepare("select id from mcp_elicitations where state='pending'").pluck();
    await vi.waitFor(() => expect(open.get()).toBeTruthy(), { timeout: 5000 });
    return z.string().parse(open.get());
  };
  const fill = (id: string) =>
    client.mcp.respondElicitation({
      id,
      action: 'accept',
      values: { 'shipping address': 'Ferry Wharf', 'passenger name': 'River Guest' },
    });
  return { ...f, server, args, run, form, fill };
}

it('R5859 the form of an MCP server reaches the person when a CLI called the tool', async () => {
  const { invoke, args, answer, run, form, fill } = await booking();
  const action = invoke(args, call('mcp__booking__ask'));
  await answer();
  const id = await form();
  expect(await run()).toBe('waiting_input');
  await fill(id);
  expect((await action).data).toContain('Booking acknowledged');
  expect(await run()).toBe('running');
});

it('R5859 a form and an approval of two calls of a CLI wait side by side', async () => {
  const { invoke, args, answer, run, form, fill, start, pending } = await booking();
  const first = invoke(args, call('mcp__booking__ask'));
  await answer();
  const id = await form();
  const second = invoke(args, call('shell', { command: 'printf beside', cwd: start.cwd }));
  await vi.waitFor(async () => expect(await pending()).toBeDefined(), { timeout: 5000 });
  await answer();
  expect((await second).data).toContain('beside');
  expect(await run()).toBe('waiting_input');
  await fill(id);
  expect((await first).data).toContain('Booking acknowledged');
  expect(await run()).toBe('running');
});

it('R5851 a call that waits for the person holds no other call of the CLI back', async () => {
  const f = await liveFixture('codex', { execute: true });
  const h = await f.rt.start(f.start);
  const args = config(f.peers[0].out);
  await f.rt.send(h, f.turn);
  const shell = f.invoke(args, call('shell', { command: 'printf beside', cwd: f.start.cwd }));
  await vi.waitFor(async () => expect(await f.pending()).toBeDefined(), { timeout: 5000 });
  expect((await f.invoke(args, call('list_dir', { path: '.' }))).data).toContain('"result"');
  expect(await f.pending()).toBeDefined();
  await f.answer();
  expect((await shell).data).toContain('beside');
});

it('R5859 a question that came after an approval does not leave the run waiting', async () => {
  const f = await liveFixture('codex', { execute: true });
  const h = await f.rt.start(f.start);
  const args = config(f.peers[0].out);
  await f.rt.send(h, f.turn);
  const { client, db } = f.t;
  const run = async () => (await client.runs.get({ id: f.turn.runId })).state;
  const shell = f.invoke(args, call('shell', { command: 'printf beside', cwd: f.start.cwd }));
  await vi.waitFor(async () => expect(await f.pending()).toBeDefined(), { timeout: 5000 });
  const fields = [{ id: 'when', label: 'When?', kind: 'text' }];
  const question = f.invoke(args, call('ask_user', { title: 'Ferry', fields }));
  const open = db.prepare("select id from agent_inputs where state='pending'").pluck();
  await vi.waitFor(() => expect(open.get()).toBeTruthy(), { timeout: 5000 });
  await f.answer();
  expect((await shell).data).toContain('beside');
  expect(await run()).toBe('waiting_approval');
  await f.answerForm({ when: 'Noon' });
  expect((await question).data).toContain('Noon');
  expect(await run()).toBe('running');
});

async function claude() {
  const f = await liveFixture('claude-cli', { execute: true });
  const h = await f.rt.start(f.start);
  const argv = f.spawn.mock.calls[0]?.[0] ?? [];
  const file = argv[argv.indexOf('--mcp-config') + 1] ?? '';
  const config = z
    .object({
      mcpServers: z.strictObject({
        koda: z.object({ command: z.literal('koda-test'), args: z.array(z.string()) }),
      }),
    })
    .parse(JSON.parse(await readFile(file, 'utf8')));
  const [prefix, mode, ...flags] = config.mcpServers.koda.args;
  expect([prefix, mode]).toEqual(['test-entry', 'mcp']);
  const settings = argv[argv.indexOf('--settings') + 1] ?? '';
  expect(await readFile(settings, 'utf8')).toContain('pre-tool-use');
  await f.rt.send(h, f.turn);
  return { ...f, flags };
}

it('R5856 a question of Claude Code reaches the person, and the answers go back to it', async () => {
  const { invoke, flags, answerForm, pending } = await claude();
  const option = (label: string) => ({ label, description: label + ' it is' });
  const questions = [
    { question: 'Which colour?', header: 'Look', options: ['Red', 'Blue'].map(option) },
    {
      question: 'Which days?',
      header: 'Days',
      multiSelect: true,
      options: ['Monday', 'Tuesday', 'Friday'].map(option),
    },
  ];
  const hook = {
    hook_event_name: 'PreToolUse',
    tool_name: 'AskUserQuestion',
    tool_input: { questions },
    tool_use_id: 'question-1',
  };
  expect((await invoke(['pre-tool-use', ...flags], hook)).data).toContain('"ask"');
  const prompt = {
    tool_name: 'AskUserQuestion',
    tool_use_id: 'question-1',
    input: { questions },
  };
  const action = invoke(['mcp', ...flags], call('approve', prompt));
  await answerForm({ q0: 'Blue', q1: ['Monday', 'Friday'] });
  const { result } = z
    .object({ result: z.object({ content: z.array(z.object({ text: z.string() })) }) })
    .parse(JSON.parse((await action).data));
  expect(JSON.parse(result.content[0]?.text ?? '')).toEqual({
    behavior: 'allow',
    updatedInput: {
      questions,
      answers: { 'Which colour?': 'Blue', 'Which days?': 'Monday, Friday' },
    },
  });
  expect(await pending()).toBeUndefined();
});

it('L05 AC 24, 41: the real Claude helper returns ask and consumes exactly the reviewed call', async () => {
  const { t, start, invoke, flags, answer, turn } = await claude();
  const input = { command: 'printf local', cwd: start.cwd };
  const prompt = { tool_name: 'Bash', tool_use_id: 'call-1', input };
  const hook = {
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: input,
    tool_use_id: 'call-1',
  };
  expect((await invoke(['pre-tool-use', ...flags], hook)).data).toContain('"ask"');
  const request = call('approve', prompt);
  const action = invoke(['mcp', ...flags], request);
  await answer();
  expect((await action).data).toContain('allow');
  expect((await invoke(['mcp', ...flags], request)).data).toContain('deny');
  expect(
    t.db.prepare('select executor,decision from tool_calls where run_id=?').all(turn.runId),
  ).toEqual([{ executor: 'runtime', decision: 'ask' }]);
});
