import { realpath } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture } from './m4-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
const base = { name: 'atlas', scope: { kind: 'workspace' } } as const;
const binary = {
  transport: 'stdio',
  launch: { kind: 'binary', command: process.execPath },
  args: ['sample'],
} as const;
const remote = { transport: 'http', url: 'https://example.test/atlas', authKind: 'none' } as const;

for (const transport of ['stdio', 'http'] as const) {
  it(
    'L15 AC 4: changing ' + transport + ' transport drops incompatible fields and requires review',
    async () => {
      const t = await desktop();
      const m = t.client.mcp;
      const stdio = { ...binary, args: [...binary.args], cwd: t.home };
      const source = transport === 'stdio' ? stdio : remote;
      const patch = transport === 'stdio' ? remote : stdio;
      const {
        value: { id, configHash },
      } = await m.createServer({ ...base, ...source });
      await m.consent({ id, configHash });
      const result = await m.updateServer({ id, patch }).catch(() => null);
      expect(result?.value).toMatchObject({
        transport: patch.transport,
        attention: 'consent',
        enabled: false,
      });
      const { config } = await m.getServer({ id });
      expect(config.transport).toBe(patch.transport);
      if (config.transport === 'http') {
        expect(config.launch).toBeUndefined();
        expect(config.cwd).toBeUndefined();
        expect(config.args).toEqual([]);
      } else expect(config.url).toBeUndefined();
    },
  );
}
it('L15 AC 4: explicit working directory reset restores default and invalidates approval', async () => {
  const t = await desktop();
  const m = t.client.mcp;
  const {
    value: { id, configHash },
  } = await m.createServer({ ...base, ...binary, args: [], cwd: t.home });
  await m.consent({ id, configHash });
  await m.updateServer({ id, patch: { name: 'atlas2' } });
  expect((await m.getServer({ id })).config.cwd).toBe(t.home);
  const result = await m.updateServer({ id, patch: { cwd: null } }).catch(() => null);
  expect(result?.value.attention).toBe('consent');
  expect((await m.getServer({ id })).config.cwd).toBeUndefined();
});
it('L15 §9: server inventory follows enabled approved tools, leaving the review list intact', async () => {
  const t = await desktop();
  const m = t.client.mcp;
  const {
    value: { id, configHash },
  } = await m.createServer({
    ...base,
    ...binary,
    args: [await realpath('test/fixtures/mcp-launch/s8-search.mjs')],
    cwd: t.home,
  });
  await m.consent({ id, configHash });
  const {
    value: { toolsHash },
  } = await m.previewTools({ id });
  await m.setEnabled({ id, enabled: true, toolsHash });
  await m.setToolEnabled({ serverId: id, name: 'search_web', enabled: false });
  const view = await m.getServer({ id });
  expect(view).toMatchObject({ toolCount: 1, tools: ['web_search'] });
  expect((await m.listServers({})).items).toMatchObject([{ toolCount: 1, tools: ['web_search'] }]);
  expect((await m.listTools({ serverId: id })).tools).toHaveLength(2);
  await m.removeServer({ id });
});

it('L15 AC 4: a stale editor cannot overwrite a newer launch configuration', async () => {
  const t = await desktop();
  const m = t.client.mcp;
  const {
    value: { id, configHash },
  } = await m.createServer({ ...base, ...remote });
  const { value: changed } = await m.updateServer({
    id,
    patch: { url: 'https://example.test/new' },
  });
  expect(changed.configHash).not.toBe(configHash);
  await m.consent({ id, configHash: changed.configHash });
  await expect(
    m.updateServer({ id, expectedConfigHash: configHash, patch: { url: remote.url } }),
  ).rejects.toMatchObject({ code: 'mcp.hash_stale' });
  const current = await m.getServer({ id });
  expect(current.configHash).toBe(changed.configHash);
  expect(current.config.url).toBe('https://example.test/new');
  expect(current.attention).not.toBe('consent');
  await m.updateServer({ id, expectedConfigHash: changed.configHash, patch: { url: remote.url } });
  expect((await m.getServer({ id })).config.url).toBe(remote.url);
});
