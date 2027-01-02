import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { resolveRuntimeHelper } from '../../src/core/host/runtime-helper';
import { realClock } from '../../src/core/kernel';
import { tempDir } from '../../src/core/kernel/testing';
import { listenRuntimeBridge } from '../../src/core/provider-net';
import { CORE_CLI } from './real-core';
import { REAL_CORE_LEG } from './transport';

type Dispatch = Parameters<typeof listenRuntimeBridge>[0]['handle'];
const host = {
  moduleUrl: pathToFileURL(CORE_CLI).href,
  execPath: process.execPath,
  electron: false,
  developmentNode: null,
  resourcesPath: undefined,
  platform: process.platform,
  arch: process.arch,
};
const hook = (permissionDecision: string) =>
  JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision } });
const tool = JSON.stringify({ tool_name: 'Read', tool_input: { file_path: 'notes.txt' } });
const ping = (id: number) => JSON.stringify({ jsonrpc: '2.0', id, method: 'ping' });

async function fixture(dispatch: Dispatch) {
  const dir = tempDir('koda helper ');
  onTestFinished(dir.cleanup);
  const handle = vi.fn(dispatch);
  let nonce = 1;
  const peer = await listenRuntimeBridge({
    clock: realClock,
    random: (n) => Buffer.alloc(n, nonce++),
    processId: 'fixture',
    helper: true,
    crossSession: vi.fn(),
    rejected: vi.fn(),
    handle,
  });
  onTestFinished(peer.close);
  const file = join(dir.path, 'transport');
  writeFileSync(file, peer.token, { mode: 0o600 });
  const helper = resolveRuntimeHelper(host);
  if (!helper) throw new Error('The built Core has no local helper');
  const env = {
    HOME: dir.path,
    USERPROFILE: dir.path,
    TMPDIR: dir.path,
    TEMP: dir.path,
    TMP: dir.path,
    PATH: '',
  };
  function launch(mode: 'pre-tool-use' | 'mcp', body: string, spec = helper) {
    if (!spec) throw new Error('missing executable');
    const args = [...spec.args, mode, '--port', String(peer.port), '--token-file', file];
    const child = spawn(spec.command, args, { cwd: dir.path, windowsHide: true, env });
    expect(child.spawnargs.some((arg) => arg.includes(peer.token))).toBe(false);
    let out = '';
    let diagnostics = false;
    let failed: string | undefined;
    child.stderr.on('data', () => {
      diagnostics = true;
    });
    child.stdout.setEncoding('utf8').on('data', (data: string) => {
      out += data;
    });
    child.stdin.on('error', () => {});
    child.on('error', (error: NodeJS.ErrnoException) => {
      failed = error.code;
    });
    const exit = new Promise<number | null>((resolve) => child.once('close', resolve));
    onTestFinished(async () => {
      if (child.pid && child.exitCode === null && !child.signalCode) child.kill();
      await exit;
    });
    child.stdin.end(body);
    async function result() {
      const code = await exit;
      expect(diagnostics).toBe(false);
      expect(out.includes(peer.token)).toBe(false);
      return { code, out, failed };
    }
    return { child, result };
  }
  return { peer, handle, launch, file };
}

describe.runIf(REAL_CORE_LEG)('compiled local runtime helper', () => {
  it('L05 AC 8 and L05 AC 20 deliver a signed decision and deny a lost bridge', async () => {
    const f = await fixture(async () => hook('ask'));
    const first = await f.launch('pre-tool-use', tool).result();
    expect(first).toMatchObject({ code: 0, out: hook('ask') + '\n' });
    expect(f.handle).toHaveBeenCalledWith('/pre-tool-use', JSON.parse(tool), expect.anything());
    await f.peer.close();
    const second = await f.launch('pre-tool-use', tool).result();
    expect(second).toMatchObject({ code: 0, out: hook('deny') + '\n' });
    expect(f.handle).toHaveBeenCalledOnce();
  });

  it('L05 §5.6 drains full MCP responses, skips notifications and stops on EOF', async () => {
    const text = 'K'.repeat(256 * 1024);
    let id = 0;
    const f = await fixture(async (_path, value) => {
      if (!Object.hasOwn(Object(value), 'id')) return '';
      return JSON.stringify({ jsonrpc: '2.0', id: ++id, result: { text } });
    });
    const notification = JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' });
    const frames = [ping(1), notification, ping(2)].join('\n') + '\n';
    const { code, out } = await f.launch('mcp', frames).result();
    expect(code).toBe(0);
    const expected = [1, 2].map((id) => JSON.stringify({ jsonrpc: '2.0', id, result: { text } }));
    expect(out === expected.join('\n') + '\n').toBe(true);
    expect(f.handle.mock.calls.map(([path]) => path)).toEqual(['/mcp', '/mcp', '/mcp']);
  });

  it('L05 AC 8 rejects a different bridge key without sending a tool body', async () => {
    const f = await fixture(async () => hook('allow'));
    writeFileSync(f.file, 'fixture.' + Buffer.alloc(32, 9).toString('base64url'));
    expect(await f.launch('pre-tool-use', tool).result()).toMatchObject({
      code: 0,
      out: hook('deny') + '\n',
    });
    // The CLI hears that this one call failed, and its other calls go on (R5851).
    const { code, out } = await f.launch('mcp', ping(1)).result();
    expect(code).toBe(0);
    expect(JSON.parse(out)).toEqual({
      jsonrpc: '2.0',
      id: 1,
      error: { code: -32603, message: 'runtime.hook_unreachable' },
    });
    expect(f.handle).not.toHaveBeenCalled();
  });

  it('L05 §5.6 aborts pending mediation when the helper is terminated', async () => {
    const aborted = vi.fn();
    const f = await fixture(
      (_path, _value, signal) =>
        new Promise((resolve) => {
          signal.addEventListener(
            'abort',
            () => {
              aborted();
              resolve(hook('allow'));
            },
            { once: true },
          );
        }),
    );
    const pending = f.launch('pre-tool-use', tool);
    await vi.waitFor(() => expect(f.handle).toHaveBeenCalledOnce(), { timeout: 4000 });
    expect(pending.child.kill()).toBe(true);
    const result = await pending.result();
    expect(result.code).not.toBe(0);
    expect(result.out).toBe('');
    await vi.waitFor(() => expect(aborted).toHaveBeenCalledOnce());
  });

  it('L29 §5.2 a removed interpreter leaves no fallback or signed request', async () => {
    const f = await fixture(async () => hook('allow'));
    const staging = tempDir();
    const execPath = join(staging.path, 'temporary.exe');
    writeFileSync(execPath, 'fixture', { mode: 0o700 });
    const stale = resolveRuntimeHelper({ ...host, execPath });
    staging.cleanup();
    expect(stale).toBeDefined();
    const result = await f.launch('pre-tool-use', tool, stale).result();
    expect(result.failed).toBe('ENOENT');
    expect(result.out).toBe('');
    expect(f.handle).not.toHaveBeenCalled();
  });
});
