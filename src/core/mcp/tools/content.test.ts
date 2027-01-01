import { Client } from '@modelcontextprotocol/client';
import { it, expect, vi } from 'vitest';
import { desktop, device, t, files } from '../../../../test/fixtures/mcp-content';
import { createRequests } from '../protocol/requests';
import { createContent } from './content';
const uri = 'file:///workspace/notice.txt';
function fixture() {
  const client = new Client({ name: 'test', version: '1' });
  vi.spyOn(client, 'getServerCapabilities').mockReturnValue({ resources: {}, prompts: {} });
  const policy = {
    serverId: t.ids.next('mcp'),
    name: 'demo',
    configHash: 'a'.repeat(64),
    scope: { kind: 'workspace' as const },
    concurrency: 2,
    callTimeoutMs: 5000,
  };
  const release = vi.fn();
  const current = vi.fn(() => true);
  const check = vi.fn();
  const { request } = createRequests(t.clock, { elicit: vi.fn(), authorize: vi.fn() });
  const api = createContent({
    ids: t.ids,
    feed: t.feed,
    uploads: files.api,
    check,
    request,
    current,
    launcher: () => ({
      acquire: async (id) => ({
        policy: { ...policy, serverId: id },
        peer: { client, close: vi.fn(), protocolVersion: 'test' },
        release,
      }),
    }),
    redactor: { containsSecret: (value) => value.includes('private-word'), redactValue: (v) => v },
  });
  return { api, client, check, release, current, serverId: policy.serverId };
}
it('L15 §5.13.1 confines opaque resource pages to their live peer and caller', async () => {
  const { api, client, serverId, release } = fixture();
  const list = vi
    .spyOn(client, 'listResources')
    .mockResolvedValueOnce({ resources: [{ name: 'report', uri }], nextCursor: 'opaque' })
    .mockResolvedValueOnce({ resources: [] });
  const first = await api.listResources({ serverId }, desktop);
  const cursor = first.nextCursor ?? '';
  expect(cursor).toBeTruthy();
  expect(first.items[0]).toMatchObject({ uri, name: 'report' });
  expect(JSON.stringify(first)).not.toContain('opaque');
  await expect(api.listResources({ serverId, cursor }, device)).rejects.toMatchObject({
    code: 'mcp.invalid_config',
  });
  await expect(api.listResources({ serverId: 'another', cursor }, desktop)).rejects.toMatchObject({
    code: 'mcp.invalid_config',
  });
  await expect(api.listResources({ serverId, cursor }, desktop)).resolves.toEqual({
    items: [],
    nextCursor: null,
  });
  expect(list).toHaveBeenCalledTimes(2);
  expect(list.mock.calls[1]?.[0]).toEqual({ cursor: 'opaque' });
  expect(release).toHaveBeenCalledTimes(4);
});
it('L15 §5.13.1 returns reviewed prompts with required arguments and blocks echoed credentials', async () => {
  const { api, client, serverId } = fixture();
  vi.spyOn(client, 'listPrompts').mockResolvedValue({
    prompts: [{ name: 'draft', arguments: [{ name: 'topic', required: true }] }],
  });
  expect(await api.listPrompts({ serverId }, desktop)).toEqual([
    { name: 'draft', title: 'draft', arguments: [{ name: 'topic', required: true }] },
  ]);
  const input = { serverId, name: 'draft', args: { topic: 'testing' } };
  const messages = [
    { role: 'user' as const, content: { type: 'text' as const, text: 'review me' } },
  ];
  const get = vi
    .spyOn(client, 'getPrompt')
    .mockResolvedValueOnce({ messages })
    .mockResolvedValue({
      messages: [{ role: 'user', content: { type: 'text', text: 'private-word' } }],
    });
  expect((await api.getPrompt(input, desktop)).value).toEqual({ messages });
  expect(get.mock.calls[0]?.[0]).toEqual({ name: 'draft', arguments: { topic: 'testing' } });
  await expect(api.getPrompt(input, desktop)).rejects.toMatchObject({ code: 'mcp.invalid_config' });
});
it('L15 §5.13.1 reads inline text and stages a session selection through L14 for that caller', async () => {
  const { api, client, serverId, check } = fixture();
  const sessionId = t.ids.next('ses');
  vi.spyOn(client, 'readResource').mockResolvedValue({ contents: [{ uri, text: 'review me' }] });
  expect((await api.readResource({ serverId, uri }, desktop)).value).toEqual({
    text: 'review me',
    mimeType: 'text/plain',
  });
  const begin = vi.spyOn(files.api.uploads, 'begin');
  const { value } = await api.readResource({ serverId, uri, sessionId }, device);
  expect(check).toHaveBeenLastCalledWith(expect.objectContaining({ serverId }), device, sessionId);
  expect(begin).toHaveBeenCalledWith({ name: 'notice.txt', size: 9 }, device);
  expect(value.upload).toMatchObject({ name: 'notice.txt', sizeBytes: 9, blobId: value.blobId });
  expect(files.reserved()).toBe(0);
});
it('L15 §5.13.1 rejects a different URI, malformed binary, a decoded credential and an invalidated lease', async () => {
  const { api, client, serverId, current } = fixture();
  const get = vi.spyOn(client, 'readResource');
  for (const item of [
    { uri: 'file:///other', text: 'unrelated' },
    { uri, blob: '%%%' },
    { uri, blob: Buffer.from('private-word').toString('base64') },
  ]) {
    get.mockResolvedValueOnce({ contents: [item] });
    await expect(api.readResource({ serverId, uri }, desktop)).rejects.toMatchObject({
      code: 'mcp.invalid_config',
    });
  }
  current.mockReturnValueOnce(true).mockReturnValue(false);
  get.mockResolvedValueOnce({ contents: [{ uri, text: 'do not return' }] });
  await expect(api.readResource({ serverId, uri }, desktop)).rejects.toMatchObject({
    code: 'mcp.not_running',
  });
});
