import { it, expect, vi } from 'vitest';
import { testKernel } from '../kernel/testing';
import { connectors, readConnector } from './connectors';
import type { ConnectorAccount } from './source-ports';
const selection = [{ externalId: 'first', name: 'One' }];
it('L13 AC 16: native tiles remain visible and missing MCP fetch requires a credential until an API account is available', async () => {
  const t = testKernel(),
    id = t.ids.next('acc');
  const notion: ConnectorAccount = {
    brand: 'notion',
    id,
    mode: 'mcp',
    fetchAvailable: false,
    browse: vi.fn(),
    fetchFile: vi.fn(),
  };
  const accounts = [notion];
  const c = connectors(() => accounts);
  expect(c.sources()).toHaveLength(9);
  for (const brand of ['google-drive', 'dropbox'])
    expect(c.sources()).toContainEqual(
      expect.objectContaining({ brand, mode: 'native', needs: 'connect' }),
    );
  expect(c.sources()).toContainEqual(
    expect.objectContaining({ brand: 'onedrive', needs: 'byo-app' }),
  );
  expect(c.sources()).toContainEqual(
    expect.objectContaining({ brand: 'notion', mode: 'api', needs: 'api-credential' }),
  );
  expect(() => c.require('notion', id)).toThrow('knowledge.source_unavailable');
  const fetchFile = vi.fn(async () => ({ bytes: new TextEncoder().encode('article') }));
  accounts.push({ ...notion, mode: 'api', fetchAvailable: true, fetchFile });
  const api = c.require('notion', id);
  const read = await readConnector(
    api,
    selection,
    undefined,
    new AbortController().signal,
    async () => {},
  );
  expect(read.docs).toHaveLength(1);
  expect(fetchFile).toHaveBeenCalledWith('first', 'text/markdown', expect.anything());
});
it('L13 AC 24: Drive changes export only eligible picked documents and preserve empty deltas', async () => {
  const t = testKernel();
  const signal = new AbortController().signal;
  const fetchFile = vi.fn(async () => ({ bytes: new Uint8Array([1]) }));
  const drive: ConnectorAccount = {
    id: t.ids.next('acc'),
    brand: 'google-drive',
    mode: 'native',
    browse: vi.fn(),
    fetchFile,
    changes: async (_, cursor) => ({
      files: cursor
        ? []
        : [{ externalId: 'g', name: 'Doc', mime: 'application/vnd.google-apps.document' }],
      removed: [],
      cursor: 'next',
    }),
  };
  const first = await readConnector(drive, selection, undefined, signal, async () => {});
  expect(first.removed).toBeUndefined();
  expect(fetchFile).toHaveBeenCalledWith('g', 'text/html', signal);
  const next = await readConnector(drive, selection, first.cursor, signal, async () => {});
  expect(next.removed).toEqual([]);
  expect(next.docs).toHaveLength(0);
  expect(fetchFile).toHaveBeenCalledTimes(1);
});

it('L13 AC 16: a missing tool or a REST credential on another account does not reroute MCP reads', () => {
  const t = testKernel();
  const base: ConnectorAccount = {
    brand: 'notion',
    id: t.ids.next('acc'),
    mode: 'mcp',
    browse: vi.fn(),
    fetchFile: vi.fn(),
  };
  const pending = { ...base, id: t.ids.next('acc'), fetchAvailable: false };
  const api: ConnectorAccount = { ...base, id: t.ids.next('acc'), mode: 'api' };
  const c = connectors(() => [pending, base, api]);
  expect(c.sources().find((s) => s.brand === 'notion')).toMatchObject({
    accountIds: [base.id, api.id],
    mode: 'mcp',
  });
  expect(c.require('notion', base.id)).toBe(base);
  expect(c.require('notion', api.id)).toBe(api);
  expect(() => c.require('notion', pending.id)).toThrow('knowledge.source_unavailable');
});
