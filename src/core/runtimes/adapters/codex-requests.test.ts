import { expect, it, vi } from 'vitest';
import {
  CODEX_SERVER_REQUESTS,
  HELPER,
  ROOT,
  commandQuestion,
  helperStarts,
  item,
  mcpItem,
  messageAtOnce,
  toolQuestion,
} from '../../../../test/fixtures/codex-frames';
import { all, fixture } from './fixture';
import { createExternalRuntimes } from './index';

async function running() {
  const f = fixture();
  const registry = createExternalRuntimes(f.deps);
  const rt = registry.get('codex');
  const [p] = f.peers;
  const h = await rt.start(f.start);
  await rt.send(h, f.turn);
  const replyTo = (id: number) =>
    vi.waitFor(() => {
      const reply = p.out.find(
        (m) =>
          (m as { id?: unknown; method?: unknown }).id === id &&
          !(m as { method?: unknown }).method,
      );
      if (!reply) throw new Error(`No reply to ${id}`);
      return reply as { result?: unknown; error?: { code: number } };
    });
  async function finish() {
    p.emit({
      method: 'turn/completed',
      params: { threadId: 'T', turn: { id: 'turn', status: 'completed' } },
    });
    const events = await all(rt.events(h));
    await registry.close();
    return events;
  }
  return { ...f, p, rt, h, registry, replyTo, finish };
}
const text = (events: readonly { type: string }[]) =>
  events.flatMap((e) => (e.type === 'text.delta' && 'text' in e ? [String(e.text)] : [])).join('');

it('L05 AC 47 (R5850, R5853): Codex gets the bridge as a server it may use, with time for the person to answer', async () => {
  const { p, finish } = await running();
  expect(p.out).toContainEqual(
    expect.objectContaining({
      method: 'thread/start',
      params: expect.objectContaining({
        config: {
          mcp_servers: {
            koda: expect.objectContaining({
              default_tools_approval_mode: 'approve',
              tool_timeout_sec: 86_500,
            }),
          },
        },
      }),
    }),
  );
  await finish();
});

it('L05 AC 47 (R5856): a question about a tool goes to the guardrails with the id of the call it is about', async () => {
  const { p, deps, replyTo, finish } = await running();
  vi.mocked(deps.permission).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  p.emit(item('started', mcpItem('github', 'search', { id: 'other', arguments: { name: 'y' } })));
  p.emit(item('started', mcpItem('github', 'search')));
  p.emit(toolQuestion(70, 'github', 'search'));
  expect(await replyTo(70)).toEqual({
    id: 70,
    result: { action: 'accept', content: {}, _meta: null },
  });
  expect(vi.mocked(deps.permission).mock.calls[0]?.[2]).toMatchObject({
    callId: 'call0',
    tool: 'mcpToolCall',
    input: { server: 'github', tool: 'search', arguments: { name: 'x' } },
  });
  p.emit(toolQuestion(71, 'github', 'search'));
  expect(await replyTo(71)).toMatchObject({ result: { action: 'decline' } });
  await finish();
});

it('R5856 a form of a tool server reaches the person, and a question that Codex withdraws ends', async () => {
  const { p, deps, replyTo, finish } = await running();
  const question = (id: number) => {
    const asked = toolQuestion(id, 'github', 'search');
    return { ...asked, params: { ...asked.params, _meta: null } };
  };
  vi.mocked(deps.clientTool).mockResolvedValueOnce({ action: 'accept', content: { repo: 'koda' } });
  p.emit(question(72));
  expect(await replyTo(72)).toMatchObject({
    result: { action: 'accept', content: { repo: 'koda' } },
  });
  let withdrawn: AbortSignal | undefined;
  vi.mocked(deps.clientTool).mockImplementationOnce((_s, _t, _r, signal) => {
    withdrawn = signal;
    return new Promise(() => undefined);
  });
  p.emit(question(73));
  await vi.waitFor(() => expect(withdrawn).toBeDefined());
  p.emit({ method: 'serverRequest/resolved', params: { threadId: 'T', requestId: 73 } });
  expect(await replyTo(73)).toMatchObject({ result: { action: 'decline' } });
  expect(withdrawn?.aborted).toBe(true);
  await finish();
});

it('L05 AC 47 (R5856): every request of the protocol gets an answer of its own, and only unused ones an error', async () => {
  const { p, replyTo, finish } = await running();
  const refused: string[] = [];
  for (const [n, method] of CODEX_SERVER_REQUESTS.entries()) {
    const params = {
      ...ROOT,
      itemId: 'i',
      serverName: 's',
      mode: 'url',
      url: 'https://example.test',
      message: 'm',
      permissions: { network: { enabled: true }, fileSystem: null },
      questions: [],
    };
    p.emit({ id: 100 + n, method, params });
    if ((await replyTo(100 + n)).error) refused.push(method);
  }
  expect(refused).toEqual([
    'account/chatgptAuthTokens/refresh',
    'attestation/generate',
    'applyPatchApproval',
    'execCommandApproval',
  ]);
  await finish();
});

it('R5856 a grant of more access lasts for the turn and covers what was asked', async () => {
  const { p, deps, replyTo, finish } = await running();
  const permissions = { network: { enabled: true }, fileSystem: null };
  const ask = (id: number) => ({
    id,
    method: 'item/permissions/requestApproval',
    params: { ...ROOT, itemId: 'i', permissions, reason: null },
  });
  p.emit(ask(80));
  expect(await replyTo(80)).toEqual({ id: 80, result: { permissions: {}, scope: 'turn' } });
  vi.mocked(deps.permission).mockResolvedValueOnce(true);
  p.emit(ask(81));
  expect(await replyTo(81)).toEqual({ id: 81, result: { permissions, scope: 'turn' } });
  await finish();
});

it('R5856 a host that a command wants is asked for as a host', async () => {
  const { p, deps, replyTo, finish } = await running();
  const networkApprovalContext = { host: 'example.test', protocol: 'https' };
  p.emit(commandQuestion(82, ROOT, { command: null, cwd: null, networkApprovalContext }));
  await replyTo(82);
  expect(vi.mocked(deps.permission).mock.calls[0]?.[2]).toMatchObject({
    tool: 'networkAccess',
    input: { url: 'https://example.test' },
  });
  await finish();
});

it('R5856 the first question of a turn is answered although the reply that names the turn is late', async () => {
  const f = fixture();
  const registry = createExternalRuntimes(f.deps);
  const rt = registry.get('codex');
  const [p] = f.peers;
  vi.mocked(f.deps.permission).mockResolvedValue(true);
  const before = p.input.getMockImplementation();
  p.input.mockImplementation((msg) => {
    if (msg.method !== 'turn/start') return before?.(msg);
    p.emit({ method: 'turn/started', params: { threadId: 'T', turn: { id: 'turn' } } });
    p.emit(commandQuestion(90));
    setImmediate(() => p.emit({ id: msg.id, result: { turn: { id: 'turn' } } }));
  });
  const h = await rt.start(f.start);
  await rt.send(h, f.turn);
  await vi.waitFor(() => expect(p.out).toContainEqual({ id: 90, result: { decision: 'accept' } }));
  await registry.close();
});

it('L05 AC 47 (R5856): what a helper of Codex asks and does belongs to the turn, and its words do not', async () => {
  const { p, deps, replyTo, finish } = await running();
  vi.mocked(deps.permission).mockResolvedValue(true);
  p.emit(commandQuestion(60, HELPER));
  expect(await replyTo(60)).toMatchObject({ error: { code: -32601 } });
  for (const frame of helperStarts) p.emit(frame);
  p.emit(item('started', { type: 'commandExecution', id: 'command-1', command: 'ls' }, HELPER));
  p.emit(commandQuestion(61, HELPER));
  expect(await replyTo(61)).toEqual({ id: 61, result: { decision: 'accept' } });
  p.emit({
    method: 'item/agentMessage/delta',
    params: { ...HELPER, itemId: 'm', delta: 'a note for the other agent' },
  });
  p.emit({
    method: 'thread/tokenUsage/updated',
    params: {
      ...HELPER,
      tokenUsage: { last: { inputTokens: 7, totalTokens: 9 }, modelContextWindow: 100 },
    },
  });
  p.emit(
    item('completed', { type: 'commandExecution', id: 'command-1', status: 'completed' }, HELPER),
  );
  p.emit({
    method: 'turn/completed',
    params: { threadId: HELPER.threadId, turn: { id: HELPER.turnId, status: 'completed' } },
  });
  const events = await finish();
  expect(events.map((e) => e.type)).toEqual([
    'turn.started',
    'tool.requested',
    'tool.started',
    'usage.reported',
    'tool.finished',
    'turn.completed',
  ]);
});

it('L05 AC 47 (R5857): a message that Codex sends at once is shown once, apart from the one before it', async () => {
  const { p, finish } = await running();
  const say = (itemId: string, delta: string) =>
    p.emit({ method: 'item/agentMessage/delta', params: { ...ROOT, itemId, delta } });
  say('m1', 'I start ');
  say('m1', 'now.');
  p.emit({ ...messageAtOnce('completed', 'm1', 'I start now.') });
  p.emit(messageAtOnce('started', 'm2', 'Which colour?'));
  p.emit(messageAtOnce('completed', 'm2', 'Which colour?'));
  say('m3', 'Done.');
  expect(text(await finish())).toBe('I start now.\n\nWhich colour?\n\nDone.');
});
