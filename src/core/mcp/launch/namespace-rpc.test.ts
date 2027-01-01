import { realpath } from 'node:fs/promises';
import { expect, it, onTestFinished } from 'vitest';
import { tempDir } from '../../kernel/testing';
import {
  createInProcessClient,
  openTestCore,
  fakeHostBridge,
  fakeOsUser,
  testKeyWrapper,
} from '../../api/testing';

it('L15 AC 22 and AC 13 keep an SDK tool disabled after a rename and remove it on a locked restart', async () => {
  const data = tempDir('namespace-data-');
  const home = tempDir('namespace-home-');
  onTestFinished(() => {
    data.cleanup();
    home.cleanup();
  });
  function open(day: number) {
    const t = openTestCore({}, data.path, {
      clockStart: Date.UTC(2026, 0, day),
      storage: { osTmpDir: home.path },
      ports: {
        runtime: { platform: process.platform, node: process.versions.node },
        hostBridge: fakeHostBridge({ 'vault.anchorRead': () => ({ unsupported: true }) }),
        keyWrapper: testKeyWrapper(),
        osUser: fakeOsUser({ homeDir: home.path }),
      },
    });
    const { core } = t;
    core.markReady();
    core.recordClient('connected', {
      clientId: 'in-process',
      kind: 'desktop',
      principal: 'local-desktop',
    });
    let closed = false;
    async function close() {
      if (closed) return;
      closed = true;
      try {
        await core.drain('quit', 15000);
      } finally {
        t.close();
      }
    }
    onTestFinished(close);
    const rows = () =>
      core.db.conn
        .prepare("SELECT name,enabled,mac FROM tool_definitions WHERE origin='mcp'")
        .all();
    return { client: createInProcessClient(core), passphrase: t.passphrase, close, rows };
  }
  const first = open(1);
  const { vault, mcp, tools } = first.client;
  await vault.setup({ method: 'passphrase', passphrase: first.passphrase });
  async function enable(manager: typeof mcp, serverName: string) {
    const {
      value: { id, configHash },
    } = await manager.createServer({
      name: serverName,
      transport: 'stdio',
      scope: { kind: 'workspace' },
      launch: { kind: 'binary', command: process.execPath },
      args: [await realpath('test/fixtures/mcp-launch/s8-server.mjs')],
      cwd: home.path,
    });
    await manager.consent({ id, configHash });
    const {
      value: { toolsHash },
    } = await manager.previewTools({ id });
    await manager.setEnabled({ id, enabled: true, toolsHash });
    return id;
  }
  const id = await enable(mcp, 'demo');
  const name = 'mcp__demo__inspect';
  await tools.setOverride({
    name,
    enabled: false,
    classes: ['execute', 'delete'],
    deferred: false,
  });
  await mcp.updateServer({ id, patch: { name: 'renamed' } });
  const next = 'mcp__renamed__inspect';
  expect(first.rows()).toEqual([{ name: next, enabled: 0, mac: expect.stringMatching(/^vk_/) }]);
  await expect(tools.get({ name })).rejects.toMatchObject({ code: 'tool.not_found' });
  expect(await tools.get({ name: next })).toMatchObject({
    originRef: id,
    enabled: false,
    effectiveClasses: expect.arrayContaining(['delete']),
    deferred: false,
  });
  await first.close();
  const second = open(2);
  expect((await second.client.vault.status({})).state).toBe('locked');
  await second.client.mcp.removeServer({ id });
  expect(second.rows()).toEqual([]);
  await second.client.vault.unlock({ passphrase: first.passphrase });
  expect(second.rows()).toEqual([]);
  const other = await enable(second.client.mcp, 'renamed');
  expect(other).not.toEqual(id);
  const fresh = await second.client.tools.get({ name: next });
  expect(fresh).toMatchObject({ originRef: other, enabled: true, deferred: true });
  expect(fresh.effectiveClasses).not.toContain('delete');
});
