import { expect, it, vi } from 'vitest';
import { all, fixture } from './fixture';
import { createExternalRuntimes } from './index';

it('L05 AC 1, 9, 19, 20 — ACP protocol handles a complete tool, approval, plan and stop in order', async () => {
  const {
    start,
    turn,
    launch,
    deps,
    peers: [p],
  } = fixture();
  launch.argv = ['peer'];
  launch.mediation = 'acp';
  launch.helper = { command: 'koda-hook', args: ['--token-file', 'private'] };
  start.installation = 'acp:acp_00000000000000000000000000';
  start.permissionMode = 'auto-edit';
  const registry = createExternalRuntimes(deps);
  const rt = registry.select(start.installation);
  let prompt: unknown;
  p.input.mockImplementation(({ id, method }) => {
    const answer = (result: unknown) => p.emit({ jsonrpc: '2.0', id, result });
    const update = (update: unknown) =>
      p.emit({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update } });
    if (method === 'initialize')
      answer({ protocolVersion: 1, agentCapabilities: {}, authMethods: [] });
    if (method === 'session/new')
      answer({
        sessionId: 's',
        modes: {
          currentModeId: 'default',
          availableModes: [
            { id: 'default', name: 'Default' },
            { id: 'auto', name: 'Auto' },
            { id: 'acceptEdits', name: 'Accept edits' },
          ],
        },
      });
    if (method === 'session/set_mode') answer({});
    if (method === 'session/prompt') {
      prompt = id;
      update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'why' } });
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'yes' } });
      update({
        sessionUpdate: 'tool_call',
        toolCallId: 'c',
        title: 'Read',
        kind: 'read',
        status: 'in_progress',
      });
      p.emit({
        jsonrpc: '2.0',
        method: 'session/request_permission',
        id: 34,
        params: {
          sessionId: 's',
          toolCall: { toolCallId: 'c', kind: 'read' },
          options: [
            { optionId: 'always', name: 'always', kind: 'allow_always' },
            { optionId: 'once', name: 'once', kind: 'allow_once' },
          ],
        },
      });
    }
    if (id === 34 && !method) {
      update({ sessionUpdate: 'plan', entries: [] });
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'c', status: 'completed' });
      p.emit({ jsonrpc: '2.0', id: prompt, result: { stopReason: 'end_turn' } });
    }
  });
  deps.permission = vi.fn(async () => true);
  try {
    const h = await rt.start(start);
    expect(p.out).toContainEqual(
      expect.objectContaining({
        method: 'session/new',
        params: expect.objectContaining({
          mcpServers: [
            {
              name: 'koda',
              command: 'koda-hook',
              args: ['mcp', '--token-file', 'private'],
              env: [],
            },
          ],
        }),
      }),
    );
    expect(p.out).toContainEqual(
      expect.objectContaining({
        method: 'session/set_mode',
        params: expect.objectContaining({ modeId: 'acceptEdits' }),
      }),
    );
    await rt.send(h, turn);
    const events = await all(rt.events(h));
    expect(events.map((e) => e.type)).toEqual([
      'turn.started',
      'reasoning.delta',
      'text.delta',
      'tool.requested',
      'tool.started',
      'plan.updated',
      'tool.finished',
      'turn.completed',
    ]);
    expect(p.out).toContainEqual(
      expect.objectContaining({
        id: 34,
        result: { outcome: { outcome: 'selected', optionId: 'once' } },
      }),
    );
    expect(deps.finished).toHaveBeenCalledWith(start, turn, 'c');
  } finally {
    await registry.close();
  }
});

it('L05 AC 2, 15, 24, 42 — Claude deltas report successful writes once before turn completion', async () => {
  const {
    start,
    turn,
    launch,
    deps,
    peers: [p],
  } = fixture();
  start.installation = 'claude-cli';
  launch.argv = ['claude'];
  launch.mediation = 'http-hook';
  launch.steer = true;
  const registry = createExternalRuntimes(deps);
  const rt = registry.select(start.installation);
  try {
    const h = await rt.start(start);
    await rt.send(h, turn);
    expect(await rt.steer(h, { ...turn, message: 'note' })).toBe('injected');
    p.emit({
      type: 'assistant',
      message: {
        content: [{ type: 'tool_use', name: 'Write', id: 'call', input: { file_path: 'a.md' } }],
      },
    });
    p.emit({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'call', is_error: false }] },
    });
    p.emit({ type: 'result', modelUsage: { a: { inputTokens: 1 }, b: { outputTokens: 3 } } });
    const events = await all(rt.events(h));
    expect(events.map((e) => e.type)).toEqual([
      'turn.started',
      'tool.requested',
      'tool.started',
      'tool.finished',
      'file.changed',
      'usage.reported',
      'usage.reported',
      'turn.completed',
    ]);
    expect(deps.finished).toHaveBeenCalledExactlyOnceWith(start, turn, 'call');
  } finally {
    await registry.close();
  }
});

it('L05 AC 2 — Codex input, usage, rates and deferred steering stay within the active turn', async () => {
  const {
    start,
    turn,
    launch,
    deps,
    peers: [p],
  } = fixture();
  const registry = createExternalRuntimes(deps);
  const rt = registry.get('codex');
  launch.steer = false;
  deps.clientTool = vi.fn(async () => ({ answers: { q: { answers: ['yes'] } } }));
  try {
    const h = await rt.start(start);
    await rt.send(h, turn);
    expect(await rt.steer(h, turn)).toBe('queued');
    const params = { threadId: 'T', turnId: 'turn' };
    p.emit({
      id: 44,
      method: 'item/tool/requestUserInput',
      params: { ...params, questions: [{ id: 'q', question: 'ok?' }] },
    });
    await vi.waitFor(() =>
      expect(p.out).toContainEqual({ id: 44, result: { answers: { q: { answers: ['yes'] } } } }),
    );
    p.emit({
      method: 'thread/tokenUsage/updated',
      params: {
        ...params,
        tokenUsage: {
          last: {
            inputTokens: 25,
            cachedInputTokens: 5,
            outputTokens: 5,
            reasoningOutputTokens: 2,
            totalTokens: 30,
          },
          modelContextWindow: 300,
        },
      },
    });
    p.emit({
      method: 'account/rateLimits/updated',
      params: { rateLimits: { primary: { usedPercent: 50, resetsAt: 100 } } },
    });
    p.emit({
      method: 'turn/completed',
      params: { threadId: 'T', turn: { id: 'turn', status: 'completed' } },
    });
    expect(await all(rt.events(h))).toMatchObject([
      { type: 'turn.started' },
      { type: 'input.requested', requestId: '44' },
      {
        type: 'usage.reported',
        usage: { inputTokens: 20, cacheReadTokens: 5, outputTokens: 3, reasoningTokens: 2 },
      },
      { type: 'context.reported', usedTokens: 30, limitTokens: 300 },
      { type: 'rate_limit.reported', windows: [{ used: 50 }] },
      { type: 'turn.completed' },
    ]);
  } finally {
    await registry.close();
  }
});

it('L05 AC 11, 16 — an expired handshake cannot attach a process later', async () => {
  const {
    clock,
    start,
    peers: [p],
    deps,
  } = fixture();
  const registry = createExternalRuntimes(deps);
  p.input.mockImplementation(() => {});
  const opening = registry.get('codex').start(start);
  await vi.waitFor(() => expect(p.input).toHaveBeenCalled());
  clock.advance(30000);
  await expect(opening).rejects.toMatchObject({ code: 'runtime.start_timeout' });
  expect(p.proc.kill).toHaveBeenCalledOnce();
  expect(deps.established).not.toHaveBeenCalled();
  await registry.close();
});
