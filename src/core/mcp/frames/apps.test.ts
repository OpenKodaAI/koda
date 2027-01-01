import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { createMcpDialer } from '../protocol/dialer';
import { realClock } from '../../kernel';
import { Client } from '@modelcontextprotocol/client';
import { expect, it, vi, onTestFinished } from 'vitest';
import { migratedTestDb, seedToolRun } from '../../db/testing';
import { createMcpFrames } from './index';

function fixture() {
  const t = migratedTestDb();
  const run = seedToolRun(t);
  const serverId = t.ids.next('mcp');
  const policy = {
    serverId,
    name: 'widget',
    scope: { kind: 'workspace' as const },
    configHash: '0'.repeat(64),
    callTimeoutMs: 5000,
    concurrency: 1,
  };
  const toolCallId = t.ids.next('stp');
  const resourceUri = 'ui://widget/home';
  const client = new Client({ name: 'test', version: '1' });
  const caller = { principal: 'local-desktop' as const, clientId: 'desktop' };
  const device = { principal: 'device:test' as const, clientId: 'phone' };
  const input = { policy, client, caller, ...run, toolCallId, resourceUri };
  const db = t.db.conn;
  db.prepare(
    `insert into mcp_servers(id,name,transport,url,enabled,consented_hash,config_hash,app_origins_json,created_at,updated_at)
 values (?,'widget','http','https://widget.test',1,?,?,'["https://approved.test","https://extra.test"]',0,0)`,
  ).run(serverId, policy.configHash, policy.configHash);
  db.prepare(
    `insert into mcp_tools(server_id,name,exposed_name,input_schema_json,def_hash,approved_hash,state,risk_json,seen_at)
 values (?,'echo','widget_echo','{}','a','a','approved','[]',0)`,
  ).run(serverId);
  const content = {
    uri: resourceUri,
    mimeType: 'text/html;profile=mcp-app',
    text: '<main>widget</main>',
    _meta: {
      ui: { csp: { connectDomains: ['https://approved.test', 'https://unapproved.test'] } },
    },
  };
  const read = vi.spyOn(client, 'readResource').mockResolvedValue({ contents: [content] });
  const enabled = vi.fn(() => true);
  const invoke = vi.fn(async () => ({ result: 'ok' }));
  const blobId = 'blb_' + 'a'.repeat(64);
  const put = vi.fn(async () => ({ id: blobId, sizeBytes: content.text.length }));
  const readBlob = vi.fn(async () => Buffer.from(content.text));
  const frames = createMcpFrames({
    ...t,
    enabled,
    check: vi.fn(),
    invoke,
    open: async () => {},
    wait: async () => {},
    blobs: { put },
    readBlob,
  });
  const frameToken = toolCallId + ':' + blobId;
  const call = {
    tool: 'echo',
    args: {},
    frameToken,
    gestureToken: t.clock.now() + ':' + 'a'.repeat(32),
  };
  onTestFinished(() => {
    frames.close();
    t.close();
  });
  return {
    ...t,
    frames,
    input,
    caller,
    device,
    read,
    readBlob,
    content,
    enabled,
    invoke,
    put,
    call,
    blobId,
    run,
  };
}
it('L15 AC 18: flag off appends a notice without reading the resource', async () => {
  const t = fixture();
  t.enabled.mockReturnValue(false);
  expect(await t.frames.enrich(t.input)).toEqual([
    { type: 'text', markdown: 'mcp.app_available_off' },
  ]);
  expect(t.read).not.toHaveBeenCalled();
  expect(t.put).not.toHaveBeenCalled();
});
it('L15 AC 17: binds a read to the producing step and approved CSP intersection until revoked', async () => {
  const t = fixture();
  expect(await t.frames.enrich(t.input)).toMatchObject([
    { type: 'mcp-app', frameBlobId: t.blobId, toolCallId: t.input.toolCallId },
  ]);
  const available = () => t.frames.appAvailable({ frameToken: t.call.frameToken }, t.caller);
  expect(available()).toEqual({ available: true });
  expect(t.readBlob).not.toHaveBeenCalled();
  const frame = await t.frames.mcpResource(t.call.frameToken, t.caller);
  expect(frame).toMatchObject({ html: t.content.text, connectDomains: ['https://approved.test'] });
  expect(await t.frames.mcpResource(t.input.resourceUri, t.caller)).toBeNull();
  expect(t.frames.canRead(t.device.principal, t.input.toolCallId, t.blobId)).toBe(true);
  t.frames.invalidate(t.input.policy.serverId);
  expect(t.frames.canRead(t.device.principal, t.input.toolCallId, t.blobId)).toBe(false);
  expect(() => frame?.check()).toThrow();
  expect(available()).toEqual({ available: false });
  expect(t.readBlob).toHaveBeenCalledTimes(1);
});
it.each(['caller', 'device'] as const)(
  'L15 AC 17 / L15 AC 18: %s requires a recent single-use gesture and a same-server approved tool',
  async (viewer) => {
    const t = fixture();
    await t.frames.enrich(t.input);
    const call = (input: typeof t.call) => t.frames.appToolCall(input, t[viewer]);
    await expect(call({ ...t.call, gestureToken: '' })).rejects.toMatchObject({
      code: 'mcp.app_gesture_required',
    });
    await expect(call({ ...t.call, tool: 'foreign' })).rejects.toMatchObject({
      code: 'mcp.app_tool_foreign',
    });
    const second = { ...t.call, gestureToken: t.clock.now() + ':' + 'b'.repeat(32) };
    await expect(call(second)).resolves.toMatchObject({ value: { result: 'ok' } });
    await expect(call(second)).rejects.toMatchObject({ code: 'mcp.app_gesture_required' });
    t.clock.advance(5001);
    await expect(
      call({ ...t.call, gestureToken: t.call.gestureToken.replace(/a/g, 'c') }),
    ).rejects.toMatchObject({ code: 'mcp.app_gesture_required' });
    expect(t.invoke).toHaveBeenCalledTimes(1);
    expect(t.invoke).toHaveBeenCalledWith(
      {
        ...t.run,
        serverId: t.input.policy.serverId,
        configHash: t.input.policy.configHash,
        frameBlobId: t.blobId,
        toolCallId: t.input.toolCallId,
        signal: expect.any(AbortSignal),
        authorize: expect.any(Function),
        tool: 'echo',
        args: {},
        tainted: true,
      },
      t[viewer],
    );
  },
);
it('L15 AC 17: oversized and foreign resources preserve text without producing a frame', async () => {
  const t = fixture();
  t.content.uri = 'ui://other';
  expect(await t.frames.enrich(t.input)).toEqual([]);
  t.content.uri = t.input.resourceUri;
  t.content.text = '€'.repeat(800000);
  expect(await t.frames.enrich(t.input)).toEqual([]);
  expect(t.put).not.toHaveBeenCalled();
});

it('L15 AC 17: a real SDK tool advertises an app and its own resource supplies the frame', async () => {
  const t = fixture();
  const reads = vi.fn(async () => ({ contents: [t.content] }));
  const handler = createMcpHandler(
    () => {
      const server = new McpServer({ name: 'widget', version: '1' });
      server.registerResource('home', t.input.resourceUri, { mimeType: t.content.mimeType }, reads);
      server.registerTool(
        'echo',
        { _meta: { ui: { resourceUri: t.input.resourceUri } } },
        async () => ({ content: [{ type: 'text', text: 'fallback' }] }),
      );
      return server;
    },
    { logger: {} },
  );
  onTestFinished(() => handler.close());
  const dialer = createMcpDialer({
    clock: realClock,
    version: 'test',
    headers: vi.fn(),
    refresh: vi.fn(),
    checkChallenge: vi.fn(),
    stepUp: vi.fn(),
    transport: { send: (request) => handler.fetch(request) },
  });
  const peer = await dialer.connect(
    t.input.policy,
    { transport: 'http', url: 'https://widget.test/mcp', headers: new Headers(), oauth: false },
    new AbortController().signal,
  );
  try {
    const tool = (await peer.client.listTools()).tools[0];
    expect(tool?._meta).toMatchObject({ ui: { resourceUri: t.input.resourceUri } });
    const text = await peer.client.callTool({ name: 'echo', arguments: {} });
    expect(text.content).toEqual([{ type: 'text', text: 'fallback' }]);
    const input = { ...t.input, client: peer.client };
    t.enabled.mockReturnValue(false);
    expect(await t.frames.enrich(input)).toMatchObject([{ type: 'text' }]);
    expect(reads).not.toHaveBeenCalled();
    t.enabled.mockReturnValue(true);
    expect(await t.frames.enrich(input)).toMatchObject([
      { type: 'mcp-app', connectDomains: ['https://approved.test'] },
    ]);
    expect(reads).toHaveBeenCalledOnce();
  } finally {
    await peer.close();
  }
});
it('L15 AC 17: stopping during a resource read prevents blob writes and disables the bridge', async () => {
  const t = fixture();
  t.read.mockImplementationOnce(async () => {
    t.frames.invalidate(t.input.policy.serverId);
    return { contents: [t.content] };
  });
  expect(await t.frames.enrich(t.input)).toEqual([]);
  expect(t.put).not.toHaveBeenCalled();
  await expect(t.frames.appToolCall(t.call, t.caller)).rejects.toMatchObject({
    code: 'mcp.app_disabled',
  });
});
