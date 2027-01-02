import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import * as z from 'zod';
import { wrapUntrusted } from '../../tools';
import { parseCommandLine } from '../../guardrails';
import { liveFixture } from '../../../../test/fixtures/m6-bridge';
import { commandLine, terminalOutput } from './m6-bridge-terminal';
import { copilotInput, codexInput } from './m6-bridge-input';

async function acp(execute = false) {
  const f = await liveFixture('acp', { execute });
  const p = f.peers[0];
  let prompt: unknown;
  p.input.mockImplementation(({ id, method }) => {
    const reply = (result: unknown) => p.emit({ jsonrpc: '2.0', id, result });
    if (method === 'initialize')
      reply({ protocolVersion: 1, agentCapabilities: {}, authMethods: [] });
    if (method === 'session/new') reply({ sessionId: 'sid' });
    if (method === 'session/prompt') prompt = id;
    if (method === 'session/cancel')
      p.emit({ jsonrpc: '2.0', id: prompt, result: { stopReason: 'cancelled' } });
  });
  const h = await f.rt.start(f.start);
  expect(p.out).toContainEqual(
    expect.objectContaining({
      method: 'initialize',
      params: expect.objectContaining({
        clientCapabilities: {
          fs: { readTextFile: true, writeTextFile: true },
          terminal: true,
          elicitation: { form: {} },
        },
      }),
    }),
  );
  await f.rt.send(h, f.turn);
  let n = 500;
  async function request(method: string, params: object) {
    const id = n++;
    p.emit({ jsonrpc: '2.0', id, method, params: { sessionId: 'sid', ...params } });
    const answer = () => p.out.find((v) => z.object({ id: z.literal(id) }).safeParse(v).success);
    await vi.waitFor(() => expect(answer()).toBeDefined(), { timeout: 7000 });
    return z
      .object({ result: z.unknown().optional(), error: z.unknown().optional() })
      .parse(answer());
  }
  return { ...f, request };
}

it('L05 §5.6: ACP file operations use checked paths, current session, approval and ordinary tool records', async () => {
  const { t, request, start, turn, answer } = await acp();
  const path = join(start.cwd, 'notes.txt');
  await writeFile(path, 'first\nsecond\nthird');
  expect(await request('fs/read_text_file', { path, line: 2, limit: 1 })).toEqual({
    result: { content: 'second' },
  });
  expect((await request('fs/read_text_file', { sessionId: 'other', path })).error).toBeDefined();
  const denied = request('fs/write_text_file', { path, content: 'changed' });
  await answer('deny');
  expect((await denied).error).toBeDefined();
  expect(await readFile(path, 'utf8')).toBe('first\nsecond\nthird');
  const write = request('fs/write_text_file', { path, content: 'approved' });
  await answer();
  expect(await write).toEqual({ result: {} });
  expect(await readFile(path, 'utf8')).toBe('approved');
  const calls = t.db
    .prepare('select tool_name,status from tool_calls where run_id=? order by rowid')
    .all(turn.runId);
  expect(calls).toEqual([
    { tool_name: 'read_file', status: 'done' },
    { tool_name: 'write_file', status: 'denied' },
    { tool_name: 'write_file', status: 'done' },
  ]);
});

it('L05 §5.6, L15 AC 16: ACP forms validate values and reject password fields without a question', async () => {
  const { t, request, answerForm, turn } = await acp();
  const fields = (name: string, message = 'Choose') => ({
    mode: 'form',
    message,
    requestedSchema: {
      type: 'object',
      properties: { [name]: { type: 'string', enum: ['a', 'b'] } },
      required: [name],
    },
  });
  expect(await request('elicitation/create', fields('password'))).toMatchObject({
    result: { action: 'decline' },
  });
  expect(t.db.prepare('select id from agent_inputs where run_id=?').all(turn.runId)).toEqual([]);
  const response = request('elicitation/create', fields('colour'));
  await answerForm({ q0: 'b' });
  expect(await response).toMatchObject({ result: { action: 'accept', content: { colour: 'b' } } });
  const long = request('elicitation/create', fields('main-colour', 'Choose '.repeat(100)));
  await answerForm({ q0: 'a' });
  expect(await long).toMatchObject({
    result: { action: 'accept', content: { 'main-colour': 'a' } },
  });
});

it('L09 AC 71: Windows local execution respects the default and an explicit narrowing in the ACP Core', async () => {
  const { t, m3 } = await liveFixture('acp', { platform: 'win32' });
  const { targets } = m3.procs;
  expect(targets.get('local')).toEqual({
    target: 'local',
    allowUnsandboxed: true,
    acknowledged: false,
  });
  expect(targets.admitExecute('local')).toEqual({ kind: 'unsandboxed' });
  await t.client.guardrails.setAllowUnsandboxed({ value: false });
  expect(targets.admitExecute('local')).toMatchObject({
    kind: 'denied',
    reason: 'sandbox_unavailable',
  });
});

it('L05 §5.6: ACP terminal ownership and output use the approved job and its session', async () => {
  const { request, answer, runner, t, turn } = await acp(true);
  const create = request('terminal/create', {
    command: process.execPath,
    args: ['-e', "process.stdout.write('fixture-output')"],
  });
  const approval = await answer();
  const response = await create;
  const call = t.db
    .prepare(
      `select c.status, c.error_code, a.reason_codes, j.id as terminalId, j.status as job
     from tool_calls c join approvals a on a.id=c.approval_id
     left join shell_jobs j on j.step_id=c.step_id and j.session_id=c.session_id
     where c.run_id=? and c.tool_name='shell' and a.id=?`,
    )
    .get(turn.runId, approval.id);
  expect(call).toMatchObject({ status: 'done', error_code: null, terminalId: expect.any(String) });
  const id = z.object({ terminalId: z.string() }).parse(response.result);
  expect(call).toMatchObject(id);
  expect((await request('terminal/output', { terminalId: 'other' })).error).toBeDefined();
  expect(await request('terminal/wait_for_exit', id)).toMatchObject({ result: { exitCode: 0 } });
  expect(await request('terminal/output', id)).toMatchObject({
    result: { output: expect.stringContaining('fixture-output'), exitStatus: { exitCode: 0 } },
  });
  // Hold an already authorized read at the pipeline boundary while the client releases its id.
  const tools = runner.pipeline();
  const dispatch = tools.runRuntime;
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const delayed = vi.spyOn(tools, 'runRuntime').mockImplementationOnce(async (...args) => {
    const result = await dispatch(...args);
    await gate;
    return result;
  });
  const late = request('terminal/output', id);
  try {
    await vi.waitFor(() => expect(delayed).toHaveBeenCalledOnce());
    expect(await request('terminal/release', id)).toEqual({ result: {} });
  } finally {
    release();
    delayed.mockRestore();
  }
  expect((await late).error).toBeDefined();
  expect((await request('terminal/output', id)).error).toBeDefined();
});

it('L05 §5.6: ACP argv keeps spaces, quotes and shell text literal across both platforms', () => {
  const args = ['space here', "one'two", 'a;b', '$(plain)', ''];
  const command = commandLine(['echo', ...args], false);
  const parsed = parseCommandLine(command, 'posix');
  expect(parsed.commands).toHaveLength(1);
  expect(parsed.commands[0]?.args.map((a) => a.text)).toEqual(args);
  expect(commandLine(['echo', ...args], true)).toBe(
    "& 'echo' 'space here' 'one''two' 'a;b' '$(plain)' ''",
  );
  expect(() => commandLine(['echo', 'curly’quote'], true)).toThrow();
});

it('L05 §5.6: validate legacy choice and freeform answers before returning them to the peer', async () => {
  const ask = vi.fn(async () => JSON.stringify({ answered: true, values: { answer: 'Other' } }));
  expect(await copilotInput({ question: 'Choose', choices: ['Yes', 'No'] }, ask)).toEqual({
    answer: 'Other',
    wasFreeform: true,
  });
  ask.mockResolvedValueOnce(JSON.stringify({ answered: true, values: { answer: 'No' } }));
  expect(
    await copilotInput({ question: 'Choose', choices: ['Yes', 'No'], allowFreeform: false }, ask),
  ).toEqual({ answer: 'No', wasFreeform: false });
  await expect(
    codexInput({ questions: [{ id: 'q', question: 'Private', isSecret: true }] }, ask),
  ).rejects.toThrow();
  expect(ask).toHaveBeenCalledTimes(2);
});

it('L05 §5.6: truncation respects UTF-8 and retains the complete untrusted envelope', () => {
  const wrap = (value: string) =>
    wrapUntrusted(value, { source: 'shell', origin: null, id: '0000000000000001' });
  const footer = '\n[next_offset: 41; exited, exit code 0]';
  expect(terminalOutput('αβ' + footer, 3)).toEqual({ output: 'β', truncated: true });
  expect(terminalOutput(wrap('αβ' + footer), Buffer.byteLength(wrap('β')))).toEqual({
    output: wrap('β'),
    truncated: true,
  });
  expect(terminalOutput(wrap('αβ' + footer), 12)).toEqual({ output: '', truncated: true });
});

it('L05 §5.6, L08 §5.10: field aliases preserve sensitive ids and headers for the credential check', async () => {
  const ask = vi.fn(async () => JSON.stringify({ answered: true, values: { q0: 'A', q1: 'B' } }));
  const text = { id: 'answer', question: 'Enter a value' };
  await expect(codexInput({ questions: [{ ...text, id: 'apiKey' }] }, ask)).rejects.toMatchObject({
    code: 'runtime.blocked_by_policy',
  });
  await expect(
    codexInput({ questions: [text, { ...text, id: 'next', header: 'Senha' }] }, ask),
  ).rejects.toMatchObject({ code: 'runtime.blocked_by_policy' });
  expect(ask).not.toHaveBeenCalled();
  await expect(
    codexInput({ questions: [{ ...text, id: 'apiKey', options: [{ label: 'A' }] }] }, ask),
  ).resolves.toEqual({ answers: { apiKey: { answers: ['A'] } } });
  expect(ask).toHaveBeenCalledOnce();
});

it('L05 §5.6 R5856: a question or a form of Codex without limits reaches the person', async () => {
  const f = await liveFixture('codex');
  const p = f.peers[0];
  const h = await f.rt.start(f.start);
  await f.rt.send(h, f.turn);
  const reply = async (id: number, method: string, params: object) => {
    p.emit({ id, method, params: { threadId: 'T', turnId: 'turn', ...params } });
    return () => p.out.find((v) => z.object({ id: z.literal(id) }).safeParse(v).success);
  };
  const long = 'Rewrite everything ' + 'y'.repeat(300);
  const asked = await reply(700, 'item/tool/requestUserInput', {
    itemId: 'i',
    questions: [
      {
        id: 'plan',
        header: 'Plan',
        question: 'Which plan? ' + 'x'.repeat(900),
        options: [{ label: long, description: 'z'.repeat(900) }, { label: 'Stop' }],
      },
    ],
  });
  await f.answerForm({ q0: '#1' });
  await vi.waitFor(() =>
    expect(asked()).toEqual({ id: 700, result: { answers: { plan: { answers: [long] } } } }),
  );
  const form = await reply(701, 'mcpServer/elicitation/request', {
    serverName: 'docs',
    mode: 'form',
    _meta: null,
    message: 'Where? '.repeat(100),
    requestedSchema: {
      type: 'object',
      properties: { 'main-space': { type: 'string', description: 'd'.repeat(900) } },
    },
  });
  await f.answerForm({ q0: 'Home' });
  await vi.waitFor(() =>
    expect(form()).toMatchObject({
      id: 701,
      result: { action: 'accept', content: { 'main-space': 'Home' } },
    }),
  );
});

it('L05 §5.6: what a form cuts away still counts for the credential check', async () => {
  const ask = vi.fn(async () => JSON.stringify({ answered: true, values: { answer: 'Neither' } }));
  const question = 'Which of these? ' + 'x'.repeat(900);
  expect(await copilotInput({ question, choices: ['y'.repeat(300), 'Stop'] }, ask)).toEqual({
    answer: 'Neither',
    wasFreeform: true,
  });
  await expect(
    codexInput({ questions: [{ id: 'a', question: question + ' Your password?' }] }, ask),
  ).rejects.toMatchObject({ code: 'runtime.blocked_by_policy' });
  expect(ask).toHaveBeenCalledOnce();
});
