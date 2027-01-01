import { Client } from '@modelcontextprotocol/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FakeClock } from '../../kernel';
import type { McpServerPolicy } from '../ports';
import { createDiscovery, collectTools } from './discovery';

const caller = { principal: 'local-desktop' as const, clientId: 'first' };
const policy: McpServerPolicy = {
  serverId: 'server',
  configHash: 'a'.repeat(64),
  name: 'demo',
  scope: { kind: 'workspace' },
  concurrency: 2,
  callTimeoutMs: 5000,
};
const id = policy.serverId;
const item = { name: 'first', inputSchema: { type: 'object' as const } };
const redactor = { containsSecret: (text: string) => text.includes('private-word') };
function fixture() {
  const client = new Client({ name: 'test', version: '1' });
  vi.spyOn(client, 'getServerCapabilities').mockReturnValue({ tools: { listChanged: true } });
  const list = vi.spyOn(client, 'listTools').mockResolvedValue({ tools: [item] });
  const peer = { client, close: vi.fn(), protocolVersion: '2026-07-28' };
  const clock = new FakeClock(0);
  const release = vi.fn();
  const acquire = vi.fn(async () => ({ peer, policy, release }));
  const invalidate = vi.fn(async () => {});
  const observe = vi.fn(async () => ({ tools: [], toolsHash: 'a'.repeat(64) }));
  const enable = vi.fn(async () => ({ tools: [], toolsHash: 'b'.repeat(64) }));
  const reviews = { observe, enable };
  const d = createDiscovery({
    clock,
    redactor,
    launcher: () => ({ acquire, invalidate }),
    reviews,
    request: async (c, fn) => fn(c, new AbortController().signal),
  });
  return { client, peer, clock, list, release, acquire, invalidate, observe, enable, d };
}
let f: ReturnType<typeof fixture>;
beforeEach(() => {
  f = fixture();
});
afterEach(() => f.d.close());
describe('MCP discovery', () => {
  it('L15 AC 22: retains one lease until the same client approves, then refreshes on notification and timer', async () => {
    const preview = await f.d.preview(id, caller);
    expect(f.release).not.toHaveBeenCalled();
    await expect(
      f.d.enable(id, true, preview.toolsHash, { ...caller, clientId: 'second' }),
    ).rejects.toMatchObject({ code: 'mcp.hash_stale' });
    await f.d.enable(id, true, preview.toolsHash, caller);
    expect(f.acquire).toHaveBeenCalledTimes(1);
    expect(f.list).toHaveBeenCalledTimes(1);
    expect(f.release).toHaveBeenCalledTimes(1);
    expect(f.enable).toHaveBeenCalledOnce();
    f.d.changed(policy, f.client);
    expect(f.d.current(policy, f.client)).toBe(false);
    await vi.waitFor(() => expect(f.observe).toHaveBeenCalledTimes(2));
    expect(f.d.current(policy, f.client)).toBe(true);
    f.clock.advance(30 * 60_000);
    await vi.waitFor(() => expect(f.observe).toHaveBeenCalledTimes(3));
    f.d.onInvalidate(id);
    f.clock.advance(30 * 60_000);
    expect(f.observe).toHaveBeenCalledTimes(3);
  });
  it.each(['expire', 'invalidate', 'changed', 'disconnect'] as const)(
    'discards a preview on %s before a stale enable',
    async (why) => {
      const { toolsHash } = await f.d.preview(id, caller);
      if (why === 'expire') f.clock.advance(600_000);
      if (why === 'invalidate') f.d.onInvalidate(id);
      if (why === 'changed') f.d.changed(policy, f.client);
      if (why === 'disconnect') f.d.cancelClient(caller.clientId);
      expect(f.release).toHaveBeenCalledOnce();
      await expect(f.d.enable(id, true, toolsHash, caller)).rejects.toMatchObject({
        code: 'mcp.hash_stale',
      });
      expect(f.enable).not.toHaveBeenCalled();
    },
  );
  it('discards pages after invalidation while the server is still responding', async () => {
    f.list.mockImplementationOnce(async () => {
      f.d.onInvalidate(id);
      return { tools: [item] };
    });
    await expect(f.d.preview(id, caller)).rejects.toMatchObject({ code: 'mcp.hash_stale' });
    expect(f.observe).not.toHaveBeenCalled();
    expect(f.release).toHaveBeenCalledOnce();
  });
  it('paginates with cache bypass, refuses repeated cursors and keeps credential-bearing definitions off disk', async () => {
    f.list
      .mockResolvedValueOnce({ tools: [item], nextCursor: 'next' })
      .mockResolvedValueOnce({ tools: [{ ...item, name: 'second' }] });
    expect(await collectTools(f.client, redactor)).toHaveLength(2);
    expect(f.list).toHaveBeenLastCalledWith(
      { cursor: 'next' },
      expect.objectContaining({ cacheMode: 'bypass', timeout: 15000 }),
    );
    f.list.mockResolvedValue({ tools: [], nextCursor: 'loop' });
    await expect(f.d.preview(id, caller)).rejects.toMatchObject({ code: 'mcp.invalid_config' });
    f.list.mockResolvedValue({ tools: [{ ...item, description: 'private-word' }] });
    await expect(f.d.preview(id, caller)).rejects.toMatchObject({ code: 'mcp.invalid_config' });
    expect(f.observe).not.toHaveBeenCalled();
    expect(f.release).toHaveBeenCalledTimes(2);
  });
  it('requires no tools capability for a resource-only server', async () => {
    vi.mocked(f.client.getServerCapabilities).mockReturnValue({ resources: {} });
    await expect(collectTools(f.client, redactor)).resolves.toEqual([]);
    expect(f.list).not.toHaveBeenCalled();
  });
});
