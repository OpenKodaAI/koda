import {
  PROTOCOL_VERSION_META_KEY,
  CLIENT_CAPABILITIES_META_KEY,
} from '@modelcontextprotocol/server';
import { PassThrough, Readable } from 'node:stream';
import { join } from 'node:path';
import { statSync, existsSync } from 'node:fs';
import { it, expect, vi, onTestFinished } from 'vitest';
import { testKernel, tempDir } from '../../kernel/testing';
import { createLocalWorkspace } from '../../workspace';
import type { ExternalStart, ExternalTurn } from '../ports';
import { openRuntimeBridge } from './bridge';
import { runRuntimeHelper } from './helper';
import type { RuntimeMediation } from './mediation';

const hook = { tool_use_id: 'test', tool_name: 'Read', tool_input: { file_path: 'notes.md' } };
async function fixture(socket = false, file = false) {
  const { clock, ids } = testKernel();
  const dir = tempDir();
  onTestFinished(dir.cleanup);
  const workspace = createLocalWorkspace({
    clock,
    guard: () => 'ok',
    sandbox: 'unavailable',
    trashDir: join(dir.path, 'trash'),
    token: ids.ulid,
  });
  const abort = new AbortController();
  const start: ExternalStart = {
    sessionId: ids.next('ses'),
    agentId: ids.next('agt'),
    credentialId: null,
    installation: 'claude-cli',
    cwd: dir.path,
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
    runId: ids.next('run'),
    turnId: 'turn',
    message: '',
    signal: abort.signal,
  };
  const permission = vi.fn<RuntimeMediation['permission']>(async () => true);
  const call = vi.fn(async () => ({ ok: true, text: 'model result' }));
  let counter = 1;
  const random = (n: number) => Buffer.alloc(n, counter++);
  const tokenFile = join(dir.path, 'token');
  const rejected = vi.fn(),
    crossSession = vi.fn();
  const mediation: RuntimeMediation = {
    permission,
    hook: permission,
    prompt: permission,
    call,
    clientTool: vi.fn(),
    finished: vi.fn(),
    tools: () => [{ name: 'echo', description: 'Echo', inputSchema: { type: 'object' } }],
    riskClasses: () => ['read'],
  };
  const active = vi.fn<() => { start: ExternalStart; turn: ExternalTurn; pid: number } | null>(
    () => ({ start, turn, pid: 41 }),
  );
  const bridge = await openRuntimeBridge({
    clock,
    random,
    sessionId: start.sessionId,
    processId: ids.ulid(),
    mediation,
    active,
    rejected,
    crossSession,
    ...(file ? { tokenFile } : {}),
    ...(socket ? { socket: join(dir.path, 'bridge.sock') } : {}),
  });
  start.bridge = bridge.spec;
  onTestFinished(() => bridge.close());
  async function helper(input: unknown = hook, mode = 'pre-tool-use') {
    const stdout = new PassThrough();
    let out = '';
    stdout.on('data', (chunk) => {
      out += String(chunk);
    });
    const code = await runRuntimeHelper(
      [mode, ...bridge.args],
      { stdin: Readable.from([JSON.stringify(input) + '\n']), stdout },
      bridge.env,
      random,
      clock,
    );
    return { code, out };
  }
  return { helper, bridge, call, clock, active, permission, tokenFile, rejected, crossSession };
}
it('L05 AC 8 and L05 AC 20 deny a disconnected helper and keep access out of argv', async () => {
  const f = await fixture();
  expect(f.bridge.args).toEqual(['--port', new URL(f.bridge.spec.url).port]);
  expect((await f.helper()).out).toContain('"allow"');
  expect(f.permission).toHaveBeenCalledTimes(1);
  await f.bridge.close();
  expect((await f.helper()).out).toContain('"deny"');
});
it.skipIf(process.platform === 'win32')(
  'L05 AC 22 private socket helper receives only a private key path and cleanup removes it',
  async () => {
    const f = await fixture(true, true);
    expect(f.bridge.env).toEqual({});
    expect(statSync(f.tokenFile).mode & 0o777).toBe(0o600);
    expect((await f.helper()).out).toContain('"allow"');
    await f.bridge.close();
    expect(existsSync(f.tokenFile)).toBe(false);
  },
);
it('L05 AC 36 rejects malformed messages with a bounded audit', async () => {
  const f = await fixture();
  expect((await f.helper({})).out).toContain('deny');
  expect((await f.helper({})).out).toContain('deny');
  expect(f.rejected).toHaveBeenCalledTimes(1);
  expect(f.crossSession).not.toHaveBeenCalled();
  expect(f.permission).not.toHaveBeenCalled();
  expect((await f.helper()).out).toContain('"allow"');
});
it('L05 AC 41 waits beyond admission for approval and denies on lost authority', async () => {
  const f = await fixture();
  let finish: (ok: boolean) => void = () => undefined;
  f.permission.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = f.helper();
  await vi.waitFor(() => expect(f.permission).toHaveBeenCalled());
  f.clock.advance(12000);
  f.active.mockReturnValue(null);
  finish(true);
  expect((await pending).out).toContain('"deny"');
});
it('L05 AC 19 sends MCP calls through the model-facing tool pipeline', async () => {
  const f = await fixture();
  const result = await f.helper(
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'echo', arguments: {} } },
    'mcp',
  );
  expect(result.out).toContain('model result');
  expect(f.call).toHaveBeenCalledTimes(1);
});
it('L05 AC 22 refuses binding a second process to an existing bridge', async () => {
  const f = await fixture();
  expect((await f.helper()).out).toContain('"allow"');
  const current = f.active();
  if (!current) throw new Error('fixture not active');
  f.active.mockReturnValue({ ...current, pid: current.pid + 1 });
  expect((await f.helper()).out).toContain('"deny"');
  expect(f.permission).toHaveBeenCalledTimes(1);
});
it('L05 AC 19 lists only Koda definitions plus approval and responds to initialized', async () => {
  const f = await fixture();
  const initialized = await f.helper(
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    'mcp',
  );
  expect(initialized).toEqual({ code: 0, out: '' });
  const result = await f.helper({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, 'mcp');
  expect(JSON.parse(result.out)).toMatchObject({
    result: { tools: [{ name: 'echo' }, { name: 'approve' }] },
  });
});
it('L05 AC 19 supports the per-request MCP envelope on the helper channel', async () => {
  const f = await fixture();
  const _meta = { [PROTOCOL_VERSION_META_KEY]: '2026-07-28', [CLIENT_CAPABILITIES_META_KEY]: {} };
  const result = await f.helper(
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { _meta, name: 'echo', arguments: {} } },
    'mcp',
  );
  expect(result.out).toContain('model result');
  expect(f.call).toHaveBeenCalledOnce();
});
it('L05 AC 22 accepts only a live PID and the original start across turns', async () => {
  const f = await fixture();
  const current = f.active();
  if (!current) throw new Error('fixture not active');
  f.active.mockReturnValue(null);
  expect((await f.helper()).out).toContain('"deny"');
  f.active.mockReturnValue({ ...current, pid: 0 });
  expect((await f.helper()).out).toContain('"deny"');
  expect(f.permission).not.toHaveBeenCalled();
  f.active.mockReturnValue(current);
  expect((await f.helper()).out).toContain('"allow"');
  f.active.mockReturnValue({ ...current, turn: { ...current.turn, turnId: 'next' } });
  expect((await f.helper()).out).toContain('"allow"');
  f.active.mockReturnValue({ ...current, start: { ...current.start } });
  expect((await f.helper()).out).toContain('"deny"');
  expect(f.permission).toHaveBeenCalledTimes(2);
});
