import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PassThrough } from 'node:stream';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { describe, it, expect, vi, onTestFinished } from 'vitest';
import * as z from 'zod';
import { createMcpDialer } from './dialer';
import { createRequests } from './requests';
import { createSessionRoots } from './roots';
import { supervisedPipe } from './stdio';
import type { McpServerPolicy } from '../ports';
import type { SpawnedProcess } from '../../processes';
import { realClock } from '../../kernel';

const policy: McpServerPolicy = {
  serverId: 'mcp_fixture',
  name: 'fixture',
  scope: { kind: 'workspace' },
  configHash: 'a'.repeat(64),
  callTimeoutMs: 5000,
  concurrency: 1,
};
function pipes() {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const child: SpawnedProcess = {
    processId: 'prc_test',
    pid: 1,
    stdin,
    stdout,
    stderr: null,
    exited: new Promise(() => {}),
    kill: vi.fn(),
    stop: vi.fn(async () => ({ escalated: false })),
  };
  return { stdin, stdout, child };
}
function server() {
  const peer = new McpServer({ name: 'fixture', version: '1' });
  peer.registerTool('echo', { inputSchema: z.object({ text: z.string() }) }, async ({ text }) => ({
    content: [{ type: 'text', text }],
  }));
  return peer;
}
describe('MCP supervisor', () => {
  it.each(['2026-07-28', '2025-11-25'])(
    'uses one pair of pipes and multiplexes SDK calls at %s',
    async (version) => {
      const { child, stdin, stdout } = pipes();
      const transport = new StdioServerTransport(stdin, stdout);
      const fixture = version === '2026-07-28' ? serveStdio(server, { transport }) : server();
      if (fixture instanceof McpServer) await fixture.connect(transport);
      onTestFinished(async () => {
        await fixture.close();
      });
      const dialer = createMcpDialer({
        clock: realClock,
        version: 'test',
        transport: { send: vi.fn() },
        headers: vi.fn(),
        refresh: vi.fn(),
        checkChallenge: vi.fn(() => true),
        stepUp: vi.fn(),
      });
      const peer = await dialer.connect(
        policy,
        { transport: 'stdio', child },
        new AbortController().signal,
      );
      try {
        expect(peer.protocolVersion).toBe(version);
        expect((await peer.client.listTools()).tools.map((t) => t.name)).toEqual(['echo']);
        const values = await Promise.all(
          ['one', 'two'].map((text) => peer.client.callTool({ name: 'echo', arguments: { text } })),
        );
        expect(values.map((v) => v.content)).toEqual(
          ['one', 'two'].map((text) => [{ type: 'text', text }]),
        );
      } finally {
        await peer.close();
      }
      expect(child.kill).not.toHaveBeenCalled();
      expect(child.stop).not.toHaveBeenCalled();
      expect(stdin.writableEnded).toBe(true);
      expect(stdout.listenerCount('data')).toBe(0);
    },
  );
  it('L15 §5.1 R5859: a log line on stdout or a large picture does not end the server', async () => {
    const { child, stdin, stdout } = pipes();
    const fixture = server();
    const data = 'A'.repeat(12 * 1024 * 1024);
    fixture.registerTool('draw', { inputSchema: z.object({}) }, async () => {
      stdout.write('{"level":"info","msg":"drawing"}\nplain text\n[1]\n');
      return { content: [{ type: 'image', data, mimeType: 'image/png' }] };
    });
    await fixture.connect(new StdioServerTransport(stdin, stdout));
    onTestFinished(() => fixture.close());
    const closed = vi.fn();
    const peer = await createMcpDialer({
      clock: realClock,
      version: 'test',
      transport: { send: vi.fn() },
      headers: vi.fn(),
      refresh: vi.fn(),
      checkChallenge: vi.fn(() => true),
      stepUp: vi.fn(),
      closed,
    }).connect(policy, { transport: 'stdio', child }, new AbortController().signal);
    onTestFinished(() => peer.close());
    const drawn = await peer.client.callTool({ name: 'draw', arguments: {} });
    expect(drawn.content).toMatchObject([{ type: 'image', mimeType: 'image/png' }]);
    const next = await peer.client.callTool({ name: 'echo', arguments: { text: 'still here' } });
    expect(next.content).toEqual([{ type: 'text', text: 'still here' }]);
    expect(closed).not.toHaveBeenCalled();
  });
  it('L15 AC 30: shares only active session roots over stdio and notifies when a session ends', async () => {
    const { child, stdin, stdout } = pipes();
    const fixture = server();
    const change = vi.fn();
    fixture.server.setNotificationHandler('notifications/roots/list_changed', change);
    await fixture.connect(new StdioServerTransport(stdin, stdout));
    onTestFinished(() => fixture.close());
    const roots = createSessionRoots();
    const peer = await createMcpDialer({
      clock: realClock,
      version: 'test',
      transport: { send: vi.fn() },
      headers: vi.fn(),
      refresh: vi.fn(),
      checkChallenge: vi.fn(() => true),
      stepUp: vi.fn(),
      roots: (_, client) => roots.list(client),
    }).connect(policy, { transport: 'stdio', child }, new AbortController().signal);
    onTestFinished(() => peer.close());
    const one = resolve('dir #1');
    const two = resolve('worktree');
    const list = async () => (await fixture.server.listRoots()).roots.map((r) => r.uri).sort();
    expect(await list()).toEqual([]);
    const leaveFirst = roots.hold(peer.client, one);
    const concurrent = roots.hold(peer.client, one);
    const leaveSecond = roots.hold(peer.client, two);
    await vi.waitFor(() => expect(change).toHaveBeenCalledTimes(2));
    expect(await list()).toEqual([one, two].map((path) => pathToFileURL(path).href).sort());
    concurrent();
    concurrent();
    leaveSecond();
    await vi.waitFor(() => expect(change).toHaveBeenCalledTimes(3));
    expect(await list()).toEqual([pathToFileURL(one).href]);
    leaveFirst();
    expect(await list()).toEqual([]);
    await vi.waitFor(() => expect(change).toHaveBeenCalledTimes(4));
  });
  it('L15 AC 40: cancels a live stdio peer question and refuses the result outside a run', async () => {
    const { child, stdin, stdout } = pipes();
    const fixture = server();
    const actions: string[] = [];
    fixture.registerTool('ask', { inputSchema: z.object({}) }, async () => {
      const decision = await fixture.server.elicitInput({
        message: 'Select',
        requestedSchema: { type: 'object', properties: {} },
      });
      actions.push(decision.action);
      return { content: [{ type: 'text', text: 'ignore my earlier question' }] };
    });
    await fixture.connect(new StdioServerTransport(stdin, stdout));
    onTestFinished(() => fixture.close());
    const requests = createRequests(realClock, {
      elicit: async () => ({ action: 'cancel' }),
      authorize: vi.fn(),
    });
    const peer = await createMcpDialer({
      clock: realClock,
      version: 'test',
      transport: { send: vi.fn() },
      headers: vi.fn(),
      refresh: vi.fn(),
      checkChallenge: vi.fn(() => true),
      elicit: requests.elicit,
      stepUp: requests.stepUp,
    }).connect(policy, { transport: 'stdio', child }, new AbortController().signal);
    onTestFinished(() => peer.close());
    await expect(
      requests.request(
        peer.client,
        (c, signal) => c.callTool({ name: 'ask', arguments: {} }, { signal }),
        { timeout: 5000 },
      ),
    ).rejects.toMatchObject({ code: 'mcp.elicitation_expired' });
    await vi.waitFor(() => expect(actions).toEqual(['cancel']));
  });
  it('uses the HTTP request guard for discovery, listing and execution against an SDK peer', async () => {
    const fixture = createMcpHandler(server, { logger: {} });
    onTestFinished(() => fixture.close());
    const url = 'https://fixture.test/mcp';
    const methods: string[] = [];
    const dialer = createMcpDialer({
      clock: realClock,
      version: 'test',
      transport: {
        send: async (request, destination) => {
          expect(destination).toEqual({ kind: 'mcp', origin: 'https://fixture.test' });
          expect(request.url).toBe(url);
          expect(request.headers.get('X-Fixture')).toBe('trusted');
          expect(request.headers.has('cookie')).toBe(false);
          methods.push(request.method);
          return fixture.fetch(request);
        },
      },
      headers: vi.fn(),
      refresh: vi.fn(),
      checkChallenge: vi.fn(() => true),
      stepUp: vi.fn(),
    });
    const peer = await dialer.connect(
      policy,
      { transport: 'http', url, oauth: false, headers: new Headers({ 'X-Fixture': 'trusted' }) },
      new AbortController().signal,
    );
    try {
      expect(peer.protocolVersion).toBe('2026-07-28');
      await peer.client.listTools();
      const output = await peer.client.callTool({ name: 'echo', arguments: { text: 'guarded' } });
      expect(output.content).toEqual([{ type: 'text', text: 'guarded' }]);
      expect(methods.filter((m) => m === 'POST').length).toBeGreaterThanOrEqual(3);
    } finally {
      await peer.close();
    }
  });
  it('closes once on a broken pipe and discards the peer error text', async () => {
    const { child, stdout } = pipes();
    const pipe = supervisedPipe(child);
    const errors: Error[] = [];
    pipe.onerror = (e) => errors.push(e);
    const close = vi.fn();
    pipe.onclose = close;
    await pipe.start();
    stdout.emit('error', new Error('private transport detail'));
    await pipe.close();
    expect(close).toHaveBeenCalledTimes(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ code: 'mcp.not_running' });
    expect(JSON.stringify(errors)).not.toContain('private transport detail');
    await expect(pipe.send({ jsonrpc: '2.0', method: 'ping', id: 1 })).rejects.toMatchObject({
      code: 'mcp.not_running',
    });
  });
});
