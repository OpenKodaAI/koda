import { Client } from '@modelcontextprotocol/client';
import { expect, it, vi } from 'vitest';
import { createInbox } from '../../inbox';
import { createEventStore } from '../../db';
import { t, files } from '../../../../test/fixtures/mcp-content';
import { createMcpTools } from './index';
it('L15 §4.1 uses the live preview exactly once and denies replacement of an enabled lease', async () => {
  const id = t.ids.next('mcp');
  const config = 'a'.repeat(64);
  t.db.conn
    .prepare(
      "INSERT INTO mcp_servers(id,name,transport,url,config_hash,consented_hash,created_at,updated_at) VALUES(?,'demo','http','https://mcp.test',?,?,0,0)",
    )
    .run(id, config, config);
  const tool = { name: 'find' };
  const client = new Client({ name: 'fixture', version: '1' });
  vi.spyOn(client, 'getServerCapabilities').mockReturnValue({ tools: {} });
  vi.spyOn(client, 'listTools').mockResolvedValue({
    tools: [{ ...tool, inputSchema: { type: 'object' } }],
  });
  const policy = {
    serverId: id,
    configHash: config,
    name: 'demo',
    concurrency: 1,
    callTimeoutMs: 5000,
    scope: { kind: 'workspace' as const },
  };
  const peer = { client, close: vi.fn(), protocolVersion: 'test' };
  const release = vi.fn();
  const acquire = vi.fn(async () => ({ policy, peer, release }));
  const launcher = {
    acquire,
    invalidate: vi.fn(),
    getServer: vi.fn().mockResolvedValue({ id, enabled: true, config: { name: 'demo' } }),
  };
  const invalidateFrames = vi.fn();
  const tools = createMcpTools({
    ...t,
    events: createEventStore(t),
    inbox: createInbox({ ...t, bus: { emit: vi.fn() } }),
    signing: {
      unlocked: () => true,
      async write(changes, fn) {
        return t.db.write((tx) => fn(tx, changes));
      },
      apply: vi.fn(),
      signStored: () => 'signed',
      async remove(_keys, _by, fn) {
        return t.db.write(fn);
      },
    },
    policy: () => null,
    launcher: () => launcher,
    includeTool: () => true,
    appAvailable: vi.fn(),
    appToolCall: vi.fn(),
    respondElicitation: vi.fn(),
    elicit: vi.fn(),
    authorize: vi.fn(),
    invalidateFrames,
    uploads: files.api,
    version: 'test',
    transport: { send: vi.fn() },
    headers: vi.fn(),
    refresh: vi.fn(),
    checkChallenge: vi.fn(() => true),
    check: vi.fn(),
    checkAccount: vi.fn(),
    withActivity: async (_info, run) => run(),
    redactor: { containsSecret: () => false, redactValue: (v) => v },
  });
  const caller = { principal: 'local-desktop' as const, clientId: 'desktop' };
  const { service } = tools;
  try {
    const { value } = await service.previewTools({ id }, caller);
    expect(value.tools).toHaveLength(1);
    const input = { id, enabled: true, toolsHash: value.toolsHash };
    await expect(service.setEnabled(input, { ...caller, clientId: 'other' })).rejects.toThrow();
    expect(release).not.toHaveBeenCalled();
    expect((await service.setEnabled(input, caller)).value).toEqual({ id, enabled: true });
    expect(release).toHaveBeenCalledOnce();
    await expect(service.previewTools({ id }, caller)).rejects.toMatchObject({
      code: 'mcp.hash_stale',
    });

    const signal = new AbortController().signal;
    const account = {
      integrationId: 'sample',
      transport: 'http' as const,
      allowed: () => false,
      include: () => true,
      identityTool: 'self',
    };
    const call = vi
      .spyOn(client, 'callTool')
      .mockResolvedValue({ content: [{ type: 'text', text: '{"user":"one"}' }] });
    expect((await tools.prepareAccountTools(peer, signal, account)).identity).toBeUndefined();
    expect(call).not.toHaveBeenCalled();
    vi.mocked(client.listTools).mockResolvedValue({
      tools: [{ name: 'self', inputSchema: { type: 'object' } }],
    });
    const candidate = await tools.prepareAccountTools(peer, signal, account);
    expect(candidate.identity).toEqual({ user: 'one' });
    expect(candidate.tools[0]?.state).toBe('pending');
    expect(call.mock.calls[0]?.[0]).toEqual({ name: 'self', arguments: {} });
    call.mockResolvedValueOnce({
      content: [
        { type: 'text', text: '{}' },
        { type: 'text', text: '{}' },
      ],
    });
    // An answer that says nothing is not the answer of somebody else. The tools are still there.
    const silent = await tools.prepareAccountTools(peer, signal, account);
    expect(silent).toMatchObject({ identity: undefined, tools: [{ name: 'self' }] });
    call.mockResolvedValueOnce({ content: [], isError: true, structuredContent: { user: 'one' } });
    expect((await tools.prepareAccountTools(peer, signal, account)).identity).toBeUndefined();
    call.mockResolvedValueOnce({ content: [{ type: 'text', text: 'You are user one.' }] });
    expect((await tools.prepareAccountTools(peer, signal, account)).identity).toBeUndefined();
    const [current] = tools.approved();
    expect(current).toMatchObject({
      server: { id, scope_kind: 'workspace' },
      row: { tool: { name: 'find' } },
    });
    expect(tools.approved({ name: current?.row.name ?? '' })).toHaveLength(1);
    expect(tools.approved({ name: 'absent' })).toEqual([]);
    t.db.conn.prepare("UPDATE mcp_servers SET scope_kind='agent',scope_id='agt_one'").run();
    expect(tools.approved({ scope: { agentId: 'agt_two' } })).toEqual([]);
    expect(tools.approved({ scope: { agentId: 'agt_one' } })).toHaveLength(1);
    t.db.conn.prepare('UPDATE mcp_servers SET enabled=0,consented_hash=NULL').run();
    expect(tools.approved()).toEqual([]);
    await tools.reindex({ origin: 'mcp', ref: id });
    expect(t.db.conn.prepare('SELECT * FROM tool_definitions WHERE origin=?').all('mcp')).toEqual(
      [],
    );
    expect(acquire).toHaveBeenCalledOnce();
    tools.onInvalidate(id);
    expect(invalidateFrames).toHaveBeenCalledWith(id);
  } finally {
    tools.close();
  }
});
