import { Client, ProtocolError } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KodaError } from '../../kernel';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { createSessionRoots } from '../protocol/roots';
import { createRequests } from '../protocol/requests';
import { activeTool, createDispatch, type DispatchDeps } from './dispatch';
import { accept, save, readServer, namespace } from './records';
import { compare } from './plan';
import { project } from './projection';

let t: MigratedTestDb;
const config = 'a'.repeat(64);
const policy = () => null;
const find = {
  name: 'find',
  inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
  annotations: { readOnlyHint: true },
};
const result = { content: [{ type: 'text' as const, text: 'ok' }] };
function setup(account = false) {
  const { db, clock } = t;
  const id = t.ids.next('mcp');
  const accountId = account ? t.ids.next('acc') : undefined;
  if (accountId)
    db.conn
      .prepare(
        `insert into integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at)
    values(?,'notion','external','Account','account','token',0)`,
      )
      .run(accountId);
  db.conn
    .prepare(
      `insert into mcp_servers(id,name,origin,integration_account_id,transport,url,config_hash,consented_hash,enabled,concurrency,created_at,updated_at)
    values(?,'demo',?,?,'http','https://mcp.test',?,?,1,1,0,0)`,
    )
    .run(id, account ? 'integration' : 'user', accountId ?? null, config, config);
  const server = readServer(db, id);
  const rows = compare(
    [],
    [
      find,
      { ...find, name: 'mutate', annotations: {} },
      { ...find, name: 'invalid', _meta: { ui: { visibility: ['model', 'bad'] } } },
      { ...find, name: 'display', _meta: { ui: { visibility: ['app'] } } },
    ],
    namespace(server, policy),
    0,
    false,
  ).next.map(accept);
  db.write((tx) => save(tx, id, rows));
  const client = new Client({ name: 'test', version: '1' });
  const call = vi.spyOn(client, 'callTool').mockResolvedValue(result);
  const release = vi.fn();
  const acquire = vi.fn(async () => ({
    policy: {
      serverId: id,
      accountId,
      name: 'demo',
      configHash: config,
      scope: { kind: 'workspace' as const },
      concurrency: 1,
      callTimeoutMs: 5000,
    },
    peer: { client, close: vi.fn(), protocolVersion: '2026-07-28' },
    release,
  }));
  const current = vi.fn(() => true);
  const checkAccount = vi.fn();
  const activities: Parameters<DispatchDeps['withActivity']>[0][] = [];
  const { request } = createRequests(clock, { elicit: vi.fn(), authorize: vi.fn() });
  const dispatch = createDispatch({
    db,
    clock,
    policy,
    request,
    checkAccount,
    current,
    roots: createSessionRoots(),
    redactor: { containsSecret: () => false, redactValue: (value) => value },
    launcher: () => ({ acquire }),
    withActivity(input, run) {
      activities.push(input);
      return run();
    },
  });
  const input = { serverId: id, tool: 'find', args: { q: 'topic' }, purpose: 'knowledge' };
  return {
    id,
    input,
    release,
    acquire,
    call,
    dispatch,
    server,
    rows,
    accountId,
    checkAccount,
    current,
    activities,
  };
}
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());
describe('MCP internal reads', () => {
  it('L15 AC 29: enforces approved risk and schema on the actual call', async () => {
    const f = setup();
    await expect(f.dispatch.callInternal(f.input)).resolves.toEqual(result);
    expect(f.call).toHaveBeenCalledExactlyOnceWith(
      { name: 'find', arguments: { q: 'topic' } },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(f.release).toHaveBeenCalledOnce();
    await expect(f.dispatch.callInternal({ ...f.input, tool: 'mutate' })).rejects.toMatchObject({
      code: 'mcp.internal_call_refused',
    });
    await expect(f.dispatch.callInternal({ ...f.input, args: { q: 1 } })).rejects.toMatchObject({
      code: 'tool.invalid_input',
    });
    await expect(f.dispatch.callInternal({ ...f.input, tool: 'display' })).rejects.toMatchObject({
      code: 'mcp.internal_call_refused',
    });
    await expect(f.dispatch.callInternal({ ...f.input, tool: 'invalid' })).rejects.toMatchObject({
      code: 'mcp.internal_call_refused',
    });
    expect(f.acquire).toHaveBeenCalledOnce();
    const index = project(f.server, f.rows, true, []);
    expect(index.has('mcp__demo__display')).toBe(true);
    expect(index.has('mcp__demo__invalid')).toBe(false);
  });
  it('L15 R5859: what a server answers as an error of the protocol reaches the caller as its answer', async () => {
    const f = setup();
    f.call.mockRejectedValueOnce(new ProtocolError(-32602, 'The field "since" is missing'));
    await expect(f.dispatch.callInternal(f.input)).resolves.toEqual({
      isError: true,
      content: [{ type: 'text', text: 'The field "since" is missing' }],
    });
    f.call.mockRejectedValueOnce(new Error('private details'));
    await expect(f.dispatch.callInternal(f.input)).rejects.toMatchObject({
      code: 'mcp.not_running',
    });
  });
  it('binds an account lookup to one canonical budget and one activity with no agent or content', async () => {
    const f = setup(true);
    const { tool, purpose, args } = f.input;
    const integrationAccountId = f.accountId!;
    await f.dispatch.callInternal({ integrationAccountId, tool, purpose, args });
    expect(f.activities).toEqual([
      { accountId: f.accountId, integrationId: 'notion', tool: 'find' },
    ]);
    expect(f.checkAccount).toHaveBeenCalledWith(
      integrationAccountId,
      tool,
      expect.any(String),
      purpose,
    );
    await expect(
      f.dispatch.callInternal({ integrationAccountId: 'unknown', tool, purpose, args }),
    ).rejects.toMatchObject({ code: 'mcp.internal_call_refused' });
  });
  it('L16 AC 13: only routed attempts start activity, including a cancelled acquisition', async () => {
    const f = setup(true);
    await expect(f.dispatch.callInternal({ ...f.input, args: {} })).rejects.toMatchObject({
      code: 'tool.invalid_input',
    });
    expect(f.activities).toHaveLength(0);
    const controller = new AbortController();
    f.acquire.mockImplementationOnce(async () => {
      controller.abort();
      throw new KodaError('net.timeout');
    });
    await expect(
      f.dispatch.callInternal({ ...f.input, signal: controller.signal }),
    ).rejects.toMatchObject({
      code: 'rpc.cancelled',
    });
    expect(f.activities).toHaveLength(1);
    expect(f.call).not.toHaveBeenCalled();
    expect(f.release).not.toHaveBeenCalled();
    f.acquire.mockRejectedValueOnce(new KodaError('mcp.not_running'));
    await expect(f.dispatch.callInternal(f.input)).rejects.toMatchObject({
      code: 'mcp.not_running',
    });
    expect(f.activities).toHaveLength(2);
    await expect(f.dispatch.callInternal(f.input)).resolves.toEqual(result);
    expect(f.release).toHaveBeenCalledOnce();
  });
  it('checks that approval and peer identity survive the process start', async () => {
    const f = setup();
    f.current.mockReturnValue(false);
    await expect(f.dispatch.callInternal(f.input)).rejects.toMatchObject({
      code: 'mcp.tool_changed',
    });
    expect(f.call).not.toHaveBeenCalled();
    expect(f.release).toHaveBeenCalledOnce();
    f.current.mockReturnValue(true);
    const normal = f.acquire.getMockImplementation()!;
    f.acquire.mockImplementationOnce(async () => {
      t.db.conn.prepare('UPDATE mcp_tools SET user_enabled=0').run();
      return normal();
    });
    await expect(f.dispatch.callInternal(f.input)).rejects.toMatchObject({
      code: 'mcp.tool_changed',
    });
    expect(f.call).not.toHaveBeenCalled();
    expect(f.release).toHaveBeenCalledTimes(2);
  });
  it('recomputes immutable risk at dispatch even with a valid approved hash', async () => {
    const f = setup();
    const { row } = activeTool(t.db, policy, f.id, 'find');
    t.db.conn.prepare('UPDATE mcp_tools SET risk_json=?').run('["write"]');
    await expect(f.dispatch.callInternal(f.input)).rejects.toMatchObject({
      code: 'mcp.internal_call_refused',
    });
    expect(activeTool(t.db, policy, f.id, 'find').row.hash).toBe(row.hash);
    expect(f.acquire).not.toHaveBeenCalled();
  });
  it('L15 AC 29: 61st call waits without a live lease, then revalidates consent', async () => {
    const f = setup();
    for (let n = 0; n < 60; n++) await f.dispatch.callInternal(f.input);
    const next = f.dispatch.callInternal(f.input);
    t.clock.advance(999);
    await Promise.resolve();
    expect(f.acquire).toHaveBeenCalledTimes(60);
    t.db.conn.prepare('UPDATE mcp_servers SET enabled=0, consented_hash=NULL').run();
    t.clock.advance(1);
    await expect(next).rejects.toMatchObject({ code: 'mcp.not_running' });
    expect(f.acquire).toHaveBeenCalledTimes(60);
  });
});
