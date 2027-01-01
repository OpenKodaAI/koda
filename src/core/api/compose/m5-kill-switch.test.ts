import { realpath } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { POLL } from './m4-fixture';
import { notionDesktop } from './m5-notion-client';

it('L15 AC 43: the L09 kill switch stops every live HTTP and stdio server', async () => {
  const { client, db, clock, account } = await notionDesktop();
  const { mcp, guardrails } = client;
  const managed = (await mcp.listServers({})).items.find((s) => s.accountId === account.accountId);
  if (!managed || managed.transport !== 'http') throw new Error('Missing Notion server');
  await mcp.start({ id: managed.id });

  async function local(name: string) {
    const {
      value: { id, configHash },
    } = await mcp.createServer({
      name,
      transport: 'stdio',
      scope: { kind: 'workspace' },
      launch: { kind: 'binary', command: process.execPath },
      args: [await realpath('test/fixtures/mcp-launch/platform-server.mjs')],
    });
    await mcp.consent({ id, configHash });
    const {
      value: { toolsHash },
    } = await mcp.previewTools({ id });
    await mcp.setEnabled({ id, enabled: true, toolsHash });
    return id;
  }

  const first = await local('first');
  const second = await local('second');
  const live = db
    .prepare("SELECT count(*) FROM processes WHERE owner='mcp' AND ended_at IS NULL")
    .pluck();
  async function state() {
    const { items } = await mcp.listServers({});
    return {
      status: Object.fromEntries(items.map(({ id, status }) => [id, status])),
      children: live.get(),
    };
  }
  expect(await state()).toEqual({
    status: { [managed.id]: 'running', [first]: 'running', [second]: 'running' },
    children: 2,
  });
  await guardrails.engageKillSwitch({});
  const stopped = {
    status: { [managed.id]: 'stopped', [first]: 'stopped', [second]: 'stopped' },
    children: 0,
  };
  await expect.poll(state, POLL).toEqual(stopped);
  clock.advance(60_000);
  await guardrails.releaseKillSwitch({ confirm: true });
  expect(await state()).toEqual(stopped);
  await mcp.start({ id: first });
  expect(await state()).toEqual({
    status: { ...stopped.status, [first]: 'running' },
    children: 1,
  });
});
