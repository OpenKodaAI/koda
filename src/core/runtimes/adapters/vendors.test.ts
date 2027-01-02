import { command } from './config';
import { all } from './fixture';
import { expect, it, vi } from 'vitest';
import { fixture } from './fixture';
import { createExternalRuntimes } from './index';
import { readFileSync, statSync } from 'node:fs';

it('L05 AC 1, 12, 27, 35 — Grok uses ACP over pipes, cancels pending approval and never authenticates', async () => {
  const {
    launch,
    start,
    deps,
    peers: [p],
    turn,
    spawn,
  } = fixture();
  launch.helper = { command: 'koda-hook', args: ['--socket', 'bridge.sock'] };
  launch.argv = ['grok', 'agent', 'stdio'];
  launch.mediation = 'acp';
  launch.env = { HOME: 'isolated', XDG_CONFIG_HOME: 'cfg' };
  start.installation = 'grok';
  const registry = createExternalRuntimes(deps);
  const rt = registry.select('grok');
  expect(rt.kind).toBe('acp');
  let prompt: unknown;
  p.input.mockImplementation(({ id, method }) => {
    const send = (result: unknown) => p.emit({ jsonrpc: '2.0', id, result });
    if (method === 'initialize')
      send({
        protocolVersion: 1,
        agentCapabilities: {},
        authMethods: [{ id: 'google', name: 'Google' }],
      });
    if (method === 'session/new') send({ sessionId: 'sid' });
    if (method === 'session/prompt') {
      prompt = id;
      p.emit({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'sid',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } },
        },
      });
      p.emit({
        jsonrpc: '2.0',
        id: 202,
        method: 'session/request_permission',
        params: {
          sessionId: 'sid',
          toolCall: { toolCallId: 'c', kind: 'read' },
          options: [
            { kind: 'allow_always', name: 'always', optionId: 'bad' },
            { kind: 'reject_once', name: 'no', optionId: 'deny' },
          ],
        },
      });
    }
    if (method === 'session/cancel')
      p.emit({ jsonrpc: '2.0', id: prompt, result: { stopReason: 'cancelled' } });
  });
  deps.permission = vi.fn(() => new Promise<boolean>(() => {}));
  const h = await rt.start(start);
  expect(spawn.mock.calls[0]?.[1].env).toEqual(launch.env);
  await rt.send(h, turn);
  await vi.waitFor(() => expect(deps.permission).toHaveBeenCalledOnce());
  await rt.interrupt(h, 'approval-expired');
  expect(await all(rt.events(h))).toMatchObject([
    { type: 'turn.started' },
    { type: 'text.delta', text: 'hi' },
    { type: 'turn.completed', stopReason: 'interrupted' },
  ]);
  await vi.waitFor(() =>
    expect(p.out).toContainEqual(
      expect.objectContaining({ id: 202, result: { outcome: { outcome: 'cancelled' } } }),
    ),
  );
  expect(JSON.stringify(p.out)).not.toContain('authenticate');
  await registry.close();
});

it.each(['win32', 'darwin', 'linux'] as const)(
  'L05 AC 21: run the exact hook executable and arguments on %s without a shell',
  async (platform) => {
    const { start, launch } = fixture();
    const dir = platform === 'win32' ? 'C:\\Program Files\\Koda' : '/opt/Koda App';
    const binary = platform === 'win32' ? dir + '\\Node.exe' : dir + '/node';
    const file = platform === 'win32' ? dir + '\\koda-hook.js' : dir + '/koda-hook.js';
    const args = ['--socket', 'bridge.sock'];
    const files = new Map<string, string>();
    const scratch = {
      dir,
      async write(name: string, bytes: Uint8Array) {
        files.set(name, Buffer.from(bytes).toString());
      },
      async close() {},
    };
    start.installation = 'claude-cli';
    launch.argv = ['claude'];
    launch.mediation = 'helper';
    launch.helper = { command: binary, prefix: [file], args };
    const input = { ...start, workspace: { ...start.workspace, platform } };
    await command(input, launch, scratch, 'id', false);
    const json = (name: string): unknown => JSON.parse(files.get(name) ?? 'null');
    expect(json('settings.json')).toMatchObject({
      hooks: {
        PreToolUse: [
          {
            matcher: '*',
            hooks: [
              {
                type: 'command',
                command: binary,
                args: [file, 'pre-tool-use', ...args],
                onFailure: 'block',
              },
            ],
          },
        ],
      },
    });
    expect(json('mcp.json')).toEqual({
      mcpServers: {
        koda: { command: binary, args: [file, 'mcp', ...args], timeout: 86_500_000 },
      },
    });
    launch.helper = { command: binary, args: ['\nother'] };
    await expect(command(input, launch, scratch, 'id', false)).rejects.toMatchObject({
      code: 'runtime.blocked_by_policy',
    });
  },
);

it.each(['ask', 'auto-edit', 'plan', 'full-access'] as const)(
  'L05 AC 9, 18–21 — Claude %s uses private config and one MCP bridge',
  async (mode) => {
    const { launch, start, deps, spawn } = fixture();
    launch.argv = ['claude'];
    launch.mediation = 'http-hook';
    launch.fullAccessAuthorized = true;
    launch.env = { CLAUDE_CONFIG_DIR: 'isolated' };
    start.permissionMode = mode;
    start.installation = 'claude-cli';
    const registry = createExternalRuntimes(deps);
    await registry.select(start.installation).start(start);
    const argv = spawn.mock.calls[0]?.[0] ?? [];
    const flag = (key: string) => argv[argv.indexOf(key) + 1] ?? '';
    expect(flag('--permission-mode')).toBe(
      mode === 'ask' ? 'default' : mode === 'plan' ? 'plan' : 'acceptEdits',
    );
    expect(argv).not.toContain('bypassPermissions');
    expect(JSON.stringify(argv)).not.toContain('isolated');
    const path = flag('--mcp-config');
    expect(Object.keys(JSON.parse(readFileSync(path, 'utf8')).mcpServers)).toEqual(['koda']);
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(flag('--settings'), 'utf8')).toContain('PreToolUse');
    await registry.close();
  },
);

it('L05 AC 10, 21, 37 — refuses unmediated ask or unacknowledged full access before launch', async () => {
  const { deps, launch, start, spawn } = fixture();
  launch.mediation = 'none';
  start.installation = 'claude-cli';
  start.bridge = null;
  const registry = createExternalRuntimes(deps);
  const rt = registry.select(start.installation);
  await expect(rt.start(start)).rejects.toMatchObject({ code: 'runtime.blocked_by_policy' });
  await expect(rt.start({ ...start, permissionMode: 'full-access' })).rejects.toMatchObject({
    code: 'runtime.blocked_by_policy',
  });
  expect(spawn).not.toHaveBeenCalled();
  await registry.close();
});
