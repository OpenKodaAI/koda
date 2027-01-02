import { all } from './fixture';
import { describe, expect, it, vi } from 'vitest';
import { fixture } from './fixture';
import { createExternalRuntimes } from './index';

describe('L05 process generation', () => {
  it('L05 AC 9, 26, 44 — rejects weaker active sandbox and policy before dispatch', async () => {
    const {
      deps,
      peers: [p],
      start,
    } = fixture();
    p.input.mockImplementation(
      ({ method, id }) =>
        id !== undefined &&
        p.emit({
          id,
          result:
            method === 'initialize'
              ? {}
              : {
                  thread: { id: 'T' },
                  sandbox: { type: 'workspaceWrite' },
                  approvalPolicy: 'never',
                },
        }),
    );
    const registry = createExternalRuntimes(deps);
    await expect(registry.select('codex').start(start)).rejects.toMatchObject({
      code: 'runtime.blocked_by_policy',
    });
    expect(p.proc.kill).toHaveBeenCalled();
    expect(JSON.stringify(p.out)).not.toContain('turn/start');
    await registry.close();
  });
  it('L05 AC 6, 7, 16, 19, 20, 22, 25 — starts, records and resumes the same thread', async () => {
    const {
      deps,
      spawn,
      launch,
      peers: [p, q],
      start,
      turn,
    } = fixture();
    const registry = createExternalRuntimes(deps);
    const rt = registry.get('codex');
    launch.helper = { command: 'koda-hook', args: ['--socket', 'bridge.sock'] };
    launch.env = { CODEX_HOME: 'isolated' };
    const h = await rt.start({ ...start, drive: 'ssh-channel', hostId: 'host' });
    expect(spawn.mock.calls[0]?.[1]).toMatchObject({
      streaming: true,
      stdoutOnly: true,
      env: { CODEX_HOME: 'isolated' },
    });
    expect(h.externalId).toBe('T');
    expect(deps.established).toHaveBeenCalledOnce();
    p.exit();
    await vi.waitFor(() => expect(deps.lifecycle).toHaveBeenCalledTimes(2));
    await rt.send(h, turn);
    expect(q.out).toContainEqual(
      expect.objectContaining({
        method: 'thread/resume',
        params: expect.objectContaining({ threadId: 'T' }),
      }),
    );
    q.emit({
      method: 'turn/completed',
      params: { threadId: 'T', turn: { id: 'turn', status: 'completed' } },
    });
    expect((await all(rt.events(h))).map((e) => e.type)).toEqual([
      'turn.started',
      'turn.completed',
    ]);
    await registry.close();
    expect(deps.lifecycle).toHaveBeenCalledTimes(4);
  });
  it('L05 AC 11, 40 — reserves slots until actual exit, evicts only idle processes and escalates shutdown', async () => {
    const {
      clock,
      deps,
      start,
      turn,
      peers: [p, q],
    } = fixture();
    const registry = createExternalRuntimes(deps);
    const rt = registry.get('codex');
    const h = await rt.start(start);
    p.proc.kill.mockImplementation(() => {});
    await rt.send(h, turn);
    await rt.start({ ...start, agentId: 'b' });
    const h3 = await rt.start({ ...start, agentId: 'c' });
    expect(q.proc.kill).toHaveBeenCalled();
    await rt.send(h3, turn);
    await expect(rt.start({ ...start, agentId: 'd' })).rejects.toMatchObject({
      code: 'limit.reached',
    });
    await rt.interrupt(h, 'budget');
    clock.advance(4999);
    expect(p.proc.kill).not.toHaveBeenCalled();
    clock.advance(1);
    expect(p.proc.kill).toHaveBeenCalledWith('SIGTERM');
    clock.advance(5000);
    expect(p.proc.kill).toHaveBeenCalledWith('SIGKILL');
    p.exit();
    await registry.close();
  });
});

it('L05 §5.6: process ports bind before negotiation and rotate on resume with the same PID', async () => {
  const {
    deps,
    start,
    peers: [first, second],
    turn,
  } = fixture();
  start.bridge = null;
  const released = vi.fn(async () => {});
  const done = vi.fn(async () => {});
  let port = 15151;
  const prepareBridge = vi.fn(
    async (s: typeof start, base: Awaited<ReturnType<typeof deps.launch>>) => {
      expect(s).toBe(start);
      const spec = { url: 'http://127.0.0.1:' + port++ + '/mcp', tokenFile: null };
      return { spec, launch: base, close: released };
    },
  );
  const enterTurn = vi.fn(() => done);
  const registry = createExternalRuntimes({ ...deps, prepareBridge, enterTurn });
  const rt = registry.get('codex');
  const h = await rt.start(start);
  first.exit();
  await vi.waitFor(() => expect(released).toHaveBeenCalledOnce());
  await rt.send(h, turn);
  expect(prepareBridge).toHaveBeenCalledTimes(2);
  expect(enterTurn).toHaveBeenCalledWith(start, turn, second.proc.pid, expect.any(AbortSignal));
  expect(second.out).toContainEqual(
    expect.objectContaining({
      method: 'thread/resume',
      params: expect.objectContaining({
        threadId: 'T',
        config: {
          mcp_servers: {
            koda: {
              url: 'http://127.0.0.1:15152/mcp',
              bearer_token_env_var: 'KODA_BRIDGE_TOKEN',
              default_tools_approval_mode: 'approve',
              tool_timeout_sec: 86_500,
              startup_timeout_sec: 60,
            },
          },
        },
      }),
    }),
  );
  second.emit({
    method: 'turn/completed',
    params: { threadId: 'T', turn: { id: 'turn', status: 'completed' } },
  });
  await all(rt.events(h));
  expect(done).toHaveBeenCalledOnce();
  await registry.close();
  expect(released).toHaveBeenCalledTimes(2);
  expect(start.bridge).toBeNull();
});

it('L05 §5.6: a spawn error releases its unused transport exactly once', async () => {
  const { start, spawn, deps, launch } = fixture();
  const close = vi.fn(async () => {});
  const prepareBridge = async () => ({
    spec: { url: 'http://127.0.0.1:15151/mcp', tokenFile: null },
    launch,
    close,
  });
  spawn.mockRejectedValueOnce(new Error('unavailable'));
  const registry = createExternalRuntimes({ ...deps, prepareBridge });
  await expect(registry.get('codex').start(start)).rejects.toBeDefined();
  await registry.close();
  expect(close).toHaveBeenCalledOnce();
});

it('L05 §5.6: idle compaction only acknowledges its own request and physical process', async () => {
  const {
    start,
    deps,
    peers: [p],
  } = fixture();
  const compacted = vi.fn();
  const registry = createExternalRuntimes({ ...deps, compacted });
  const rt = registry.get('codex');
  const h = await rt.start(start);
  const original = p.input.getMockImplementation();
  const completed = (threadId: string) =>
    p.emit({
      method: 'item/completed',
      params: {
        threadId,
        turnId: 'compact',
        item: { type: 'contextCompaction', beforeTokens: 180, afterTokens: 60 },
      },
    });
  p.input.mockImplementation((msg) => {
    if (msg.method !== 'thread/compact/start') return original?.(msg);
    p.emit({ id: msg.id, result: {} });
    completed('another');
    completed('T');
    completed('T');
  });
  expect(await rt.compact(h)).toBe('started');
  await vi.waitFor(() =>
    expect(compacted).toHaveBeenCalledExactlyOnceWith(start, p.proc.pid, {
      type: 'compaction.completed',
      beforeTokens: 180,
      afterTokens: 60,
    }),
  );
  await registry.close();
});

it('L05 §5.6: disposal drains the transport even after the physical process exited', async () => {
  const {
    deps,
    start,
    launch,
    peers: [peer],
  } = fixture();
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const close = vi.fn(() => barrier);
  const registry = createExternalRuntimes({
    ...deps,
    prepareBridge: async () => ({
      launch,
      spec: { url: 'http://127.0.0.1:15151/mcp', tokenFile: null },
      close,
    }),
  });
  const rt = registry.get('codex');
  const h = await rt.start(start);
  peer.exit();
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  const disposed = vi.fn();
  const done = rt.dispose(h).then(disposed);
  await new Promise<void>((resolve) => setImmediate(resolve));
  try {
    expect(disposed).not.toHaveBeenCalled();
  } finally {
    release();
    await done;
    await registry.close();
  }
  expect(disposed).toHaveBeenCalledOnce();
});
