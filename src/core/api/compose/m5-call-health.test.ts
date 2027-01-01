import { Client } from '@modelcontextprotocol/client';
import { expect, it, onTestFinished, vi } from 'vitest';
import * as mcp from '../../mcp';
import { KodaError } from '../../kernel';
import { brand as id, notionDesktop } from './m5-notion-client';

async function desktop() {
  const factory = vi.spyOn(mcp, 'createMcpTools');
  onTestFinished(() => factory.mockRestore());
  const t = await notionDesktop();
  const tools = factory.mock.results.at(-1)?.value;
  if (!tools) throw new Error('Missing composed tools');
  const { accountId } = t.account;
  const search = (signal?: AbortSignal) =>
    tools.callInternal({
      integrationAccountId: accountId,
      tool: 'notion-search',
      args: { query: '' },
      purpose: 'knowledge',
      signal,
    });
  const results = async () =>
    (await t.integrations.listActivity({ integrationId: id, accountId })).items
      .filter((item) => item.action.key === 'integration.activity.tool_call')
      .map((item) => item.result);
  const view = async () => (await t.integrations.get({ id })).accounts[0];
  return { ...t, search, results, view };
}

it('L16 AC 13 and L16 AC 37: approved reads count transport failures during session acquisition', async () => {
  const { vendor, search, results, view, integrations, account } = await desktop();
  await expect(search(AbortSignal.abort())).rejects.toMatchObject({ code: 'rpc.cancelled' });
  expect(await results()).toEqual([]);
  const send = vi.spyOn(vendor.connections.transport, 'send');
  onTestFinished(() => send.mockRestore());
  const pending: number[] = [];
  for (const code of ['net.timeout', 'net.unreachable', 'net.timeout'] as const) {
    expect(await view()).toMatchObject({ status: 'connected' });
    send.mockImplementation(async () => {
      pending.push((await results()).filter((item) => item === 'pending').length);
      throw new KodaError(code);
    });
    await expect.soft(search()).rejects.toMatchObject({ code });
  }
  expect(vendor.data.searches).toBe(0);
  expect.soft(pending).toEqual([1, 1, 1]);
  expect.soft(await results()).toEqual(['failure', 'failure', 'failure']);
  expect(await view()).toMatchObject({
    status: 'error',
    statusReason: { key: 'integrations.unreachable' },
  });
  send.mockRestore();
  await integrations.checkAccount(account);
  await search();
  expect(vendor.data.searches).toBe(1);
  expect(await results()).toContain('success');
});

it('L16 AC 13 and L16 AC 37: an MCP error result is returned without advancing successful use', async () => {
  const { search, results, db, clock, account } = await desktop();
  const last = () =>
    db
      .prepare('SELECT last_used_at FROM integration_accounts WHERE id=?')
      .pluck()
      .get(account.accountId);
  await search();
  const before = clock.now();
  expect(last()).toBe(before);
  clock.advance(1000);
  const peer = vi
    .spyOn(Client.prototype, 'callTool')
    .mockResolvedValueOnce({ content: [], isError: true });
  onTestFinished(() => peer.mockRestore());
  await expect(search()).resolves.toMatchObject({ isError: true });
  expect(await results()).toEqual(['failure', 'success']);
  expect(last()).toBe(before);
  await search();
  expect(last()).toBe(clock.now());
});

it('L16 AC 37: replacing the same workspace grant starts a fresh transport failure count', async () => {
  const { vendor, integrations, account, connect } = await desktop();
  const check = async () => (await integrations.checkAccount(account)).value;
  const offline = () =>
    vi
      .spyOn(vendor.connections.transport, 'send')
      .mockRejectedValue(new KodaError('net.unreachable'));
  const first = offline();
  expect((await check()).status).toBe('connected');
  expect((await check()).status).toBe('connected');
  first.mockRestore();
  expect((await connect('add')).accountId).toBe(account.accountId);
  const second = offline();
  onTestFinished(() => second.mockRestore());
  expect((await check()).status).toBe('connected');
  expect((await check()).status).toBe('connected');
  expect((await check()).statusReason?.key).toBe('integrations.unreachable');
});
