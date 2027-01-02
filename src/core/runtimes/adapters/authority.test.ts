import { expect, it, vi } from 'vitest';
import { fixture, all } from './fixture';
import { createExternalRuntimes } from './index';

it('L05 AC 9, 10, 20 — refuses a bridge URL outside the local process boundary', async () => {
  const { deps, start, spawn } = fixture();
  const registry = createExternalRuntimes(deps);
  const rt = registry.get('codex');
  try {
    await expect(
      rt.start({ ...start, bridge: { url: 'https://invalid.example', tokenFile: null } }),
    ).rejects.toMatchObject({ code: 'runtime.blocked_by_policy' });
    expect(spawn).not.toHaveBeenCalled();
  } finally {
    await registry.close();
  }
});

it('L05 AC 11, 25 — aborting during negotiation stops the process without waiting for handshake timeout', async () => {
  const {
    deps,
    start,
    peers: [p],
  } = fixture();
  const registry = createExternalRuntimes(deps);
  const controller = new AbortController();
  p.input.mockImplementation(() => {});
  const opening = registry.get('codex').start({ ...start, signal: controller.signal });
  const rejected = expect(opening).rejects.toMatchObject({ code: 'runtime.killed' });
  await vi.waitFor(() => expect(p.input).toHaveBeenCalled());
  controller.abort();
  try {
    await vi.waitFor(() => expect(p.proc.kill).toHaveBeenCalledOnce());
  } finally {
    await registry.close();
    await rejected;
  }
});

it('L05 AC 27 — in-flight approvals never cross a turn boundary and only once decisions are sent', async () => {
  const {
    deps,
    start,
    turn,
    peers: [p],
  } = fixture();
  deps.permission = vi.fn(async () => true);
  const registry = createExternalRuntimes(deps);
  const rt = registry.get('codex');
  try {
    const h = await rt.start(start);
    await rt.send(h, turn);
    const params = { threadId: 'T', turnId: 'turn', itemId: 'c', command: 'echo test' };
    const method = 'item/commandExecution/requestApproval';
    p.emit({ method, id: 100, params: { ...params, turnId: 'old' } });
    p.emit({ method, id: 101, params });
    await vi.waitFor(() =>
      expect(p.out).toContainEqual({ id: 101, result: { decision: 'accept' } }),
    );
    expect(deps.permission).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(p.out)).not.toContain('acceptForSession');
    p.emit({
      method: 'turn/completed',
      params: { threadId: 'T', turn: { id: 'turn', status: 'completed' } },
    });
    expect((await all(rt.events(h))).at(-1)).toMatchObject({ stopReason: 'end' });
  } finally {
    await registry.close();
  }
});

it('L05 AC 33, 44 — refuses to attach an existing conversation for a one-shot call', async () => {
  const { deps, start, spawn } = fixture();
  deps.oneShotStart = async () => ({ ...start, resumeExternalId: 'T' });
  const registry = createExternalRuntimes(deps);
  try {
    const call = registry.get('codex').oneShot({
      credentialId: 'credential',
      model: start.model,
      prompt: 'x',
      system: 'title',
      maxOutputTokens: 3,
      signal: start.signal,
    });
    const result = call.catch((e) => e);
    await vi.waitFor(async () =>
      expect(await Promise.race([result, Promise.resolve(null)])).toMatchObject({
        code: 'runtime.blocked_by_policy',
      }),
    );
    expect(spawn).not.toHaveBeenCalled();
  } finally {
    await registry.close();
  }
});

it('L05 AC 22, 25, 37 — remote launch conveys only the approved helper transport and restores identity', async () => {
  const {
    start,
    turn,
    deps,
    launch,
    peers: [p],
    spawn,
  } = fixture();
  start.hostId = 'peer';
  start.drive = 'ssh-channel';
  launch.helper = { command: '/opt/koda-hook', args: ['--socket', '/test/bridge.sock'] };
  const registry = createExternalRuntimes(deps);
  const rt = registry.get('codex');
  try {
    const h = await rt.start(start);
    expect(spawn.mock.calls[0]?.[1]).toMatchObject({ streaming: true, owner: 'runtime' });
    expect(p.out).toContainEqual(
      expect.objectContaining({
        method: 'thread/start',
        params: expect.objectContaining({
          config: {
            mcp_servers: {
              koda: {
                command: '/opt/koda-hook',
                args: ['mcp', '--socket', '/test/bridge.sock'],
                default_tools_approval_mode: 'approve',
                tool_timeout_sec: 86_500,
                startup_timeout_sec: 60,
              },
            },
          },
        }),
      }),
    );
    await rt.send(h, turn);
    p.emit({
      method: 'item/fileChange/requestApproval',
      id: 3,
      params: { threadId: 'T', turnId: 'turn', itemId: 'c' },
    });
    await vi.waitFor(() => expect(deps.permission).toHaveBeenCalledOnce());
    expect(vi.mocked(deps.permission).mock.calls[0]?.[0]).toBe(start);
    expect(vi.mocked(deps.permission).mock.calls[0]?.[1]).toBe(turn);
  } finally {
    await registry.close();
  }
});

it('L05 AC 9, 10, 26 — every Codex permission pair is explicit', async () => {
  const { codexPolicy } = await import('./config');
  const { start } = fixture();
  for (const [permissionMode, approvalPolicy, sandbox] of [
    ['plan', 'on-request', 'read-only'],
    ['ask', 'untrusted', 'workspace-write'],
    ['auto-edit', 'on-request', 'workspace-write'],
    ['full-access', 'on-request', 'workspace-write'],
  ] as const)
    expect(codexPolicy({ ...start, permissionMode }, false)).toEqual({ approvalPolicy, sandbox });
});
