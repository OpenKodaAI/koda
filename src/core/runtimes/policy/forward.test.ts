import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi, onTestFinished } from 'vitest';
import { forwarded, helper } from '../../../../test/fixtures/m6-forward';
import { createExternalRuntimes } from '../adapters';
import { openForwardedRuntimeBridge, type BridgeDeps } from './index';
import { disposition } from './matrix';

type Peer = ReturnType<typeof forwarded>;
type Opened = Awaited<ReturnType<typeof openForwardedRuntimeBridge>>;

function mode(p: Peer, bridge: Opened, requested: 'ask' | 'full-access' = 'ask') {
  const facts = {
    ...bridge.facts,
    mode: requested,
    agentId: p.deps.start.agentId,
    targetKey: p.channel.hostId,
    reportsUsage: true,
    sandboxed: false,
    systemLogin: false,
    externalAcks: [],
    ackVersion: 1,
  };
  return disposition(facts, {}, [], null, false);
}

it.skipIf(process.platform === 'win32')(
  'L05 AC 22 serves Claude MCP and hook over exactly the private stream-local reservation',
  async () => {
    const p = forwarded();
    const { start } = p.deps;
    const {
      deps,
      launch,
      spawn,
      turn,
      peers: [peer],
    } = p.f;
    launch.argv = ['claude'];
    launch.mediation = 'helper';
    const socketPath = join(p.dir, 'bridge.sock');
    const tokenFile = join(p.dir, 'bridge.token');
    const args = ['--socket', socketPath, '--token-file', tokenFile];
    let active: ReturnType<BridgeDeps['active']> = null;
    deps.enterTurn = (binding, currentTurn, pid) => {
      active = { start: binding, turn: currentTurn, pid };
      return async () => {
        active = null;
      };
    };
    deps.prepareBridge = async (binding, base) => {
      expect(binding).toBe(start);
      const bridge = await openForwardedRuntimeBridge({ ...p.deps, active: () => active });
      if (!bridge.spec) throw new Error('Expected the selected bridge');
      expect(bridge.args).toEqual(args);
      expect(bridge.spec).toEqual({ url: 'unix:' + socketPath, tokenFile });
      const verified = { ...base, helper: { command: 'koda-hook', args: bridge.args } };
      deps.launch = async () => {
        await bridge.check();
        return verified;
      };
      return { ...bridge, spec: bridge.spec, launch: verified };
    };
    const registry = createExternalRuntimes(deps);
    onTestFinished(registry.close);
    const rt = registry.select(start.installation);
    const handle = await rt.start(start);
    expect(p.reserve).toHaveBeenCalledExactlyOnceWith(
      { socketPath },
      expect.any(Function),
      expect.any(AbortSignal),
    );
    const [argv, options] = spawn.mock.calls[0]!;
    expect(options).toMatchObject({ owner: 'runtime', streaming: true, env: {} });
    const file = (flag: string) => JSON.parse(readFileSync(argv[argv.indexOf(flag) + 1]!, 'utf8'));
    expect(file('--mcp-config')).toEqual({
      mcpServers: {
        koda: { command: 'koda-hook', args: ['mcp', ...args], timeout: 86_500_000 },
      },
    });
    expect(file('--settings')).toMatchObject({
      hooks: {
        PreToolUse: [
          {
            hooks: [{ command: 'koda-hook', args: ['pre-tool-use', ...args], onFailure: 'block' }],
          },
        ],
      },
    });
    expect((await helper(p, args)).out).toContain('"deny"');
    expect(p.permission).not.toHaveBeenCalled();
    await rt.send(handle, turn);
    expect((await helper(p, args)).out).toContain('"allow"');
    expect((await helper(p, args, 'inspect')).out).toContain('accepted');
    expect(p.permission).toHaveBeenCalledOnce();
    expect(p.call).toHaveBeenCalledOnce();
    peer.exit();
    await vi.waitFor(() => expect(p.close).toHaveBeenCalledOnce());
    await rt.dispose(handle);
    expect(existsSync(socketPath)).toBe(false);
    expect(existsSync(tokenFile)).toBe(false);
    expect(p.f.clock.pendingTimers()).toBe(0);
  },
);

it('L05 AC 22, L05 AC 36 falls back to an allocated loopback forward only after explicit stream-local refusal', async () => {
  const p = forwarded();
  p.reserve.mockResolvedValueOnce('refused');
  const bridge = await openForwardedRuntimeBridge(p.deps);
  onTestFinished(bridge.close);
  expect(p.reserve.mock.calls.map(([target]) => target)).toEqual([
    { socketPath: join(p.dir, 'bridge.sock') },
    { host: '127.0.0.1', port: 0 },
  ]);
  const [flag, port] = bridge.args;
  expect(flag).toBe('--port');
  expect(Number(port)).toBeGreaterThan(0);
  expect(bridge.spec?.url).toBe('http://127.0.0.1:' + port + '/mcp');
  expect(bridge.reason).toBeNull();
  expect(bridge.facts).toEqual({ bridge: true, runtime: 'claude-cli', mediation: 'helper' });
  expect(bridge).not.toHaveProperty('env');
  expect(bridge).not.toHaveProperty('token');
  expect((await helper(p, bridge.args, 'list')).out).toContain('approve');
  expect((await helper(p, bridge.args)).out).toContain('"allow"');
  expect((await helper(p, bridge.args, 'inspect')).out).toContain('accepted');
  await bridge.close();
  await bridge.close();
  expect(p.close).toHaveBeenCalledOnce();
  expect(p.sockets()).toBe(0);
  expect((await helper(p, bridge.args)).out).toContain('"deny"');
});

it.each([true, false])(
  'L05 AC 22, L05 AC 37 resolves absent Claude mediation through policy, helper availability %s',
  async (helper) => {
    const p = forwarded('claude-cli', helper);
    p.reserve.mockResolvedValue('refused');
    const result = await openForwardedRuntimeBridge(p.deps);
    expect(result.reason).toBe(
      helper ? 'runtime.bridge_forward_refused' : 'runtime.helper_unavailable',
    );
    expect(p.reserve).toHaveBeenCalledTimes(helper ? 2 : 0);
    expect(result.facts).toEqual({ bridge: false, runtime: 'claude-cli', mediation: 'none' });
    expect(result.spec).toBeNull();
    expect(result.args).toEqual([]);
    expect(mode(p, result).mode).toBe('plan');
    expect(mode(p, result, 'full-access').mode).toBe('plan');
    expect(mode(p, result).view.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ guardrail: 'approval', level: 'N' }),
        expect.objectContaining({ guardrail: 'mcp', level: 'N' }),
      ]),
    );
    expect(p.writes()).toBe(0);
    await result.close();
  },
);

it('L05 AC 22 keeps actual Codex approval requests on the exec channel after both refusals', async () => {
  const p = forwarded('codex');
  p.reserve.mockResolvedValue('refused');
  const result = await openForwardedRuntimeBridge(p.deps);
  expect(result.reason).toBe('runtime.bridge_forward_refused');
  expect(result.facts).toEqual({ bridge: false, runtime: 'codex', mediation: 'handler' });
  const policy = mode(p, result);
  expect(policy.mode).toBe('ask');
  expect(policy.view.rows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ guardrail: 'approval', level: 'M' }),
      expect.objectContaining({ guardrail: 'mcp', level: 'N' }),
    ]),
  );
  const {
    deps,
    launch,
    turn,
    peers: [peer],
  } = p.f;
  launch.mediation = result.facts.mediation;
  const registry = createExternalRuntimes(deps);
  onTestFinished(registry.close);
  const rt = registry.get('codex');
  const handle = await rt.start(p.deps.start);
  expect(peer.out).toContainEqual(
    expect.objectContaining({
      method: 'thread/start',
      params: expect.objectContaining({ approvalPolicy: 'untrusted', config: { mcp_servers: {} } }),
    }),
  );
  await rt.send(handle, turn);
  peer.emit({
    method: 'item/fileChange/requestApproval',
    id: 3,
    params: { threadId: 'T', turnId: 'turn', itemId: 'c' },
  });
  await vi.waitFor(() => expect(deps.permission).toHaveBeenCalledOnce());
  expect(vi.mocked(deps.permission).mock.calls[0]?.[0]).toBe(p.deps.start);
  await vi.waitFor(() =>
    expect(peer.out).toContainEqual(
      expect.objectContaining({ id: 3, result: { decision: 'decline' } }),
    ),
  );
  expect(p.writes()).toBe(0);
  await result.close();
});

it('L05 AC 22 closes a waiting helper on link loss before an outstanding permission resolves', async () => {
  const p = forwarded();
  p.reserve.mockResolvedValueOnce('refused');
  const bridge = await openForwardedRuntimeBridge(p.deps);
  let resolve!: (ok: boolean) => void;
  p.permission.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const reply = helper(p, bridge.args);
  await vi.waitFor(() => expect(p.permission).toHaveBeenCalledOnce());
  p.link.abort();
  expect((await reply).out).toContain('"deny"');
  expect(p.permission.mock.calls[0]?.[3].aborted).toBe(true);
  resolve(true);
  await bridge.close();
  expect(p.close).toHaveBeenCalledOnce();
  expect(p.sockets()).toBe(0);
  expect(p.f.clock.pendingTimers()).toBe(0);
});

it('L05 AC 36 never promotes a verified Claude installation without prompt mediation', async () => {
  const p = forwarded('claude-cli', true, 'none');
  p.reserve.mockResolvedValueOnce('refused');
  const bridge = await openForwardedRuntimeBridge(p.deps);
  onTestFinished(bridge.close);
  expect(bridge.facts).toEqual({ runtime: 'claude-cli', bridge: true, mediation: 'none' });
  expect(mode(p, bridge).mode).toBe('plan');
  const list = await helper(p, bridge.args, 'list');
  expect(list.out).toContain('inspect');
  expect(list.out).not.toContain('approve');
  expect((await helper(p, bridge.args, 'approve')).out).toContain('deny');
  expect((await helper(p, bridge.args)).out).toContain('"deny"');
  expect((await helper(p, bridge.args, 'inspect')).out).toContain('accepted');
  expect(p.permission).not.toHaveBeenCalled();
  expect(p.call).toHaveBeenCalledOnce();
});
