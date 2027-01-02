import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { it, expect, vi, onTestFinished } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { createLocalWorkspace } from '../../workspace';
import type { Decision, DecisionInput } from '../../guardrails';
import type { ExternalStart, ExternalTurn } from '../ports';
import { createRuntimeMediation } from './mediation';

function fixture() {
  const t = migratedTestDb();
  onTestFinished(t.close);
  const workspace = createLocalWorkspace({
    clock: t.clock,
    guard: () => 'ok',
    sandbox: 'unavailable',
    trashDir: join(t.dir, 'trash'),
    token: t.ids.ulid,
  });
  const abort = new AbortController();
  const start: ExternalStart = {
    sessionId: t.ids.next('ses'),
    agentId: t.ids.next('agt'),
    credentialId: null,
    installation: 'claude-cli',
    cwd: t.dir,
    hostId: null,
    drive: 'local',
    workspace,
    model: { slug: 'test', effort: null },
    permissionMode: 'ask',
    instructions: '',
    bridge: null,
    signal: abort.signal,
  };
  const turn: ExternalTurn = {
    runId: t.ids.next('run'),
    turnId: 'turn',
    message: '',
    signal: abort.signal,
  };
  const decision: Decision = {
    decision: 'ask',
    effectiveMode: 'ask',
    taint: 'tainted',
    reasonCodes: [],
    ruleId: null,
    details: null,
  };
  const decide = vi.fn<(input: DecisionInput) => Decision>(() => decision);
  const ask = vi.fn(async () => true),
    active = vi.fn(() => true),
    run = vi.fn(async () => ({ ok: true, text: 'shown', private: 'hidden' })),
    markFile = vi.fn();
  const definitions = vi.fn(() => [
    { name: 'echo', description: 'test', inputSchema: { type: 'object' } },
  ]);
  const audit = vi.fn();
  const m = createRuntimeMediation({
    ...t,
    guardrails: { decide, effectiveMode: () => 'ask', visibleClasses: () => [] },
    taint: { state: () => 'tainted', markFile, seed: vi.fn() },
    audit,
    ask,
    active,
    run,
    clientTool: vi.fn(),
    definitions,
    classes: () => ['read'],
  });
  const request = { pid: 42, callId: 'one', tool: 'Bash', input: { command: 'echo local' } };
  return {
    m,
    t,
    start,
    turn,
    request,
    abort,
    decision,
    decide,
    audit,
    ask,
    active,
    run,
    markFile,
    definitions,
  };
}
it('L05 AC 24, L05 AC 27 runs every approval through guardrails with conservative fallback', async () => {
  const { m, start, turn, request, abort, decide, ask } = fixture();
  for (const [tool, classes] of [
    ['Bash', ['execute']],
    ['other', ['execute', 'write', 'network']],
  ] as const) {
    expect(await m.permission(start, turn, { ...request, tool, callId: tool }, abort.signal)).toBe(
      true,
    );
    expect(decide).toHaveBeenLastCalledWith(expect.objectContaining({ classes }));
  }
  expect(ask).toHaveBeenCalledTimes(2);
  expect(m.riskClasses('claude-cli', 'mcp__koda__echo', {})).toEqual(['read']);
  expect(m.riskClasses('acp', 'delete', {})).toEqual(['delete']);
  expect(m.riskClasses('copilot', 'url', {})).toEqual(['network']);
  expect(m.riskClasses('codex', 'fileChange', {})).toEqual(['write']);
});
it('L05 AC 41 denies changed decisions, cancellation and lost turn authority', async () => {
  const { m, start, turn, request, abort, ask, active, decide, decision } = fixture();
  decide.mockReturnValueOnce(decision).mockReturnValueOnce({ ...decision, decision: 'deny' });
  expect(await m.permission(start, turn, request, abort.signal)).toBe(false);
  ask.mockImplementationOnce(async () => {
    active.mockReturnValue(false);
    return true;
  });
  expect(await m.permission(start, turn, { ...request, callId: 'two' }, abort.signal)).toBe(false);
  active.mockReturnValue(true);
  ask.mockImplementationOnce(async () => {
    abort.abort();
    return true;
  });
  expect(await m.permission(start, turn, { ...request, callId: 'three' }, abort.signal)).toBe(
    false,
  );
});
it('L05 AC 42 marks a tainted mediated write once with the post-call hash', async () => {
  const { m, t, start, turn, request, abort, markFile } = fixture();
  const path = join(t.dir, 'notes.md');
  const call = { ...request, tool: 'Write', input: { file_path: path } };
  expect(await m.permission(start, turn, call, abort.signal)).toBe(true);
  expect(markFile).not.toHaveBeenCalled();
  writeFileSync(path, 'after');
  await m.finished(start, turn, request.callId);
  await m.finished(start, turn, request.callId);
  expect(markFile).toHaveBeenCalledTimes(1);
  expect(markFile).toHaveBeenCalledWith(
    expect.objectContaining({
      sha256: createHash('sha256').update('after').digest('hex'),
      sessionId: start.sessionId,
    }),
    expect.anything(),
  );
});
it('L05 AC 19 rechecks tool exposure at execution and exposes only model results', async () => {
  const { m, start, turn, request, abort, run, definitions } = fixture();
  const call = { ...request, tool: 'echo', input: {} };
  expect(await m.call(start, turn, call, abort.signal)).toEqual({ ok: true, text: 'shown' });
  definitions.mockReturnValue([]);
  await expect(m.call(start, turn, call, abort.signal)).rejects.toThrow();
  expect(run).toHaveBeenCalledTimes(1);
});
it('L05 AC 24 records unasked decisions without arguments or path facts', async () => {
  const { m, start, turn, request, abort, audit, decision, decide } = fixture();
  for (const result of ['deny', 'allow'] as const) {
    decide.mockReturnValueOnce({ ...decision, decision: result });
    expect(await m.permission(start, turn, request, abort.signal)).toBe(result === 'allow');
  }
  expect(decide).toHaveBeenCalledWith(
    expect.objectContaining({ facts: expect.objectContaining({ unconfinedRuntime: true }) }),
  );
  expect(audit).toHaveBeenCalledTimes(2);
  expect(audit.mock.calls[0]?.[0]).toMatchObject({ args: {}, toolName: 'Bash' });
  expect(audit.mock.calls[0]?.[0]).not.toHaveProperty('facts');
});
it('L05 AC 41 releases an approval on cancellation even if its owner has not answered', async () => {
  const { m, start, turn, request, abort, ask, t } = fixture();
  ask.mockImplementationOnce(() => new Promise<boolean>(() => undefined));
  const pending = m.permission(start, turn, request, abort.signal);
  await vi.waitFor(() => expect(ask).toHaveBeenCalled());
  t.clock.advance(12000);
  abort.abort();
  expect(await pending).toBe(false);
});
it('L05 AC 41 denies a stalled path check before asking anyone', async () => {
  const { m, start, turn, request, abort, ask, t } = fixture();
  vi.spyOn(start.workspace, 'realpath').mockImplementationOnce(
    () => new Promise<string>(() => undefined),
  );
  const pending = m.permission(start, turn, request, abort.signal);
  t.clock.advance(10000);
  expect(await pending).toBe(false);
  expect(ask).not.toHaveBeenCalled();
});
it('L05 AC 24 never treats an unregistered CLI tool as a same-name native grant', async () => {
  const { m, start, turn, request, abort, decide } = fixture();
  await m.permission(start, turn, { ...request, tool: 'read_file', input: {} }, abort.signal);
  const actual = decide.mock.calls[0]?.[0];
  expect(actual?.toolName).not.toBe('read_file');
  expect(actual?.classes).toEqual(['execute', 'write', 'network']);
});
it('L05 AC 41 binds approval to the original decision even when the same object changes', async () => {
  const { m, start, turn, request, abort, ask, decision } = fixture();
  ask.mockImplementationOnce(async () => {
    decision.effectiveMode = 'plan';
    return true;
  });
  expect(await m.permission(start, turn, request, abort.signal)).toBe(false);
});

it('L05 AC 24, 41: a Claude hook defers one exact call to its permission prompt', async () => {
  const { m, start, turn, request, abort, ask } = fixture();
  expect(await m.hook(start, turn, request, abort.signal)).toBe('ask');
  expect(ask).not.toHaveBeenCalled();
  expect(
    await m.prompt(start, turn, { ...request, input: { command: 'other' } }, abort.signal),
  ).toBe(false);
  expect(await m.prompt(start, turn, request, abort.signal)).toBe(false);
  expect(ask).not.toHaveBeenCalled();
  expect(await m.hook(start, turn, request, abort.signal)).toBe('ask');
  expect(await m.prompt(start, turn, request, abort.signal)).toBe(true);
  expect(await m.prompt(start, turn, request, abort.signal)).toBe(false);
  expect(ask).toHaveBeenCalledOnce();
});

it('L05 AC 19, 24: MCP transport accepts only an inventoried Koda tool and leaves the actual call guarded', async () => {
  const { m, start, turn, request, abort, ask, run } = fixture();
  const call = { ...request, tool: 'mcp__koda__echo', input: {} };
  expect(await m.hook(start, turn, { ...call, tool: 'mcp__koda__missing' }, abort.signal)).toBe(
    false,
  );
  expect(await m.hook(start, turn, call, abort.signal)).toBe(true);
  // Claude Code asks for it as well in its plan mode, or when a rule of the person says `ask` (R5850).
  expect(await m.prompt(start, turn, call, abort.signal)).toBe(true);
  expect(await m.prompt(start, turn, { ...call, tool: 'mcp__koda__missing' }, abort.signal)).toBe(
    false,
  );
  expect(ask).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
  await m.call(start, turn, { ...call, tool: 'echo' }, abort.signal);
  expect(run).toHaveBeenCalledOnce();
});

it('L05 AC 41: a prompt cannot cross the owner or decision that requested it', async () => {
  const { m, start, turn, request, abort, ask, decision } = fixture();
  expect(await m.hook(start, turn, request, abort.signal)).toBe('ask');
  expect(await m.prompt({ ...start }, turn, request, abort.signal)).toBe(false);
  expect(await m.hook(start, turn, request, abort.signal)).toBe('ask');
  decision.taint = 'clean';
  expect(await m.prompt(start, turn, request, abort.signal)).toBe(false);
  expect(ask).not.toHaveBeenCalled();
});
it('L05 §5.6 R5912: an edit of an ACP agent is judged by every file that it names', async () => {
  const { m, start, turn, request, abort, decide } = fixture();
  start.installation = 'kimi';
  const judge = async (tool: string, input: object) => {
    const callId = JSON.stringify(input).slice(0, 100);
    const allowed = await m.permission(
      start,
      turn,
      { ...request, tool, callId, input },
      abort.signal,
    );
    return allowed ? decide.mock.lastCall?.[0].facts : allowed;
  };
  const at = (...names: string[]) => names.map((name) => join(start.cwd, name));
  const write = (...names: string[]) => ({
    paths: at(...names).map((path) => ({ path, access: 'write' })),
  });
  // The names of the real programs: OpenCode and Kimi, Grok Build and Qwen, Vibe, Antigravity.
  for (const name of ['path', 'file_path', 'filePath', 'Path'])
    expect(await judge('edit', { rawInput: { [name]: 'a.txt', content: 'x' } })).toMatchObject(
      write('a.txt'),
    );
  const [place] = at('b.txt');
  expect(await judge('edit', { locations: [{ path: place }] })).toMatchObject(write('b.txt'));
  // What the agent shows and what its tool gets can differ. Both are judged.
  expect(
    await judge('edit', { locations: [{ path: place }], rawInput: { path: 'c.txt' } }),
  ).toMatchObject(write('c.txt', 'b.txt'));
  // An edit that names no file is a call that may do anything, and the person is asked (R5856).
  const unknown = { toolName: 'cli:acp:edit', classes: ['execute', 'write', 'network'] };
  expect(await judge('edit', { rawInput: { content: 'x' } })).not.toHaveProperty('paths');
  expect(decide.mock.lastCall?.[0]).toMatchObject(unknown);
  expect(await judge('execute', { rawInput: { CommandLine: 'ls' } })).toMatchObject({
    shell: { line: 'ls' },
  });
  expect(await judge('execute', { rawInput: { note: 'no command' } })).not.toHaveProperty('shell');
  expect(decide.mock.lastCall?.[0]).toMatchObject({ ...unknown, toolName: 'cli:acp:execute' });
});

it('R5856 calls that end between their hook and their prompt leave room for the next ones', async () => {
  const { m, start, turn, request, abort } = fixture();
  for (let n = 0; n < 300; n++)
    expect(await m.hook(start, turn, { ...request, callId: `left-${n}` }, abort.signal)).toBe(
      'ask',
    );
  expect(await m.prompt(start, turn, { ...request, callId: 'left-299' }, abort.signal)).toBe(true);
});

it('R5856 a write that failed or asks again does not use up the next writes', async () => {
  const { m, t, start, turn, request, abort, markFile } = fixture();
  const path = join(t.dir, 'notes.md');
  const write = { ...request, tool: 'Write', input: { file_path: path } };
  for (let n = 0; n < 300; n++) {
    const callId = `write-${n}`;
    expect(await m.permission(start, turn, { ...write, callId }, abort.signal)).toBe(true);
    await m.finished(start, turn, callId, false);
  }
  expect(markFile).not.toHaveBeenCalled();
  for (const _ of [1, 2]) expect(await m.permission(start, turn, write, abort.signal)).toBe(true);
  writeFileSync(path, 'after');
  await m.finished(start, turn, write.callId);
  expect(markFile).toHaveBeenCalledOnce();
});
