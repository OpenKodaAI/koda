import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { harness } from '../../../../test/fixtures/mcp-launch/harness';
import { createMcpLauncher, type AccountBinding } from './index';

const signal = new AbortController().signal;
async function fixture() {
  const h = await harness();
  const id = h.ids.next('acc');
  const request: AccountBinding = {
    draft: {
      name: 'candidate',
      transport: 'http',
      scope: { kind: 'workspace' },
      url: 'https://service.test/mcp',
      authKind: 'headers',
      headers: [{ name: 'Authorization' }],
    },
    headers: new Headers({ Authorization: 'Bearer synthetic-stage' }),
    env: {},
  };
  const accountBinding = vi.fn(async () => ({
    ...request,
    headers: new Headers({ Authorization: 'Bearer synthetic-live' }),
  }));
  const manager = createMcpLauncher({ ...h, accountBinding });
  const count = () => h.db.conn.prepare('SELECT count(*) FROM mcp_servers').pluck().get();
  const create = async () =>
    manager.stageAccount(id, request, async (peer) => peer.protocolVersion, signal);
  const insert = () =>
    h.db.conn
      .prepare(
        "INSERT INTO integration_accounts(id,integration_id,external_id,name,handle,auth_method,connected_at) VALUES (?,'linear','external','account','account','token',0)",
      )
      .run(id);
  return {
    h,
    id,
    manager,
    request,
    accountBinding,
    create,
    insert,
    count,
    async close() {
      await manager.close();
      await h.cleanup();
    },
  };
}
it('L16 AC 3: adopts an account peer with the final owner and never persists the provisional credential', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const { id, h, manager, accountBinding } = f;
  const candidate = await f.create();
  expect(f.count()).toBe(0);
  expect(h.peers[0]).toMatchObject({ transport: 'http', oauth: false });
  const first = h.peers[0];
  if (first?.transport !== 'http') throw new Error('missing HTTP preview');
  expect(first.headers.get('Authorization')).toBe('Bearer synthetic-stage');
  expect(candidate.value).toBe('2025-11-25');
  expect(accountBinding).not.toHaveBeenCalled();
  f.insert();
  const { serverId: server, created } = h.db.write((tx) => candidate.commit(tx, id));
  expect(created).toBe(true);
  expect(
    h.db.conn
      .prepare('SELECT auto_accept_tool_changes FROM mcp_servers WHERE id=?')
      .pluck()
      .get(server),
  ).toBe(1);
  await candidate.close();
  expect(f.count()).toBe(1);
  const rows = JSON.stringify(h.db.conn.prepare('SELECT * FROM mcp_servers').all());
  expect(rows).not.toContain('synthetic-stage');
  expect(rows).toContain(id);
  const lease = await manager.acquire(server, 'use');
  lease.release();
  expect(accountBinding).toHaveBeenCalledWith(id, expect.any(AbortSignal));
  const live = h.peers[1];
  if (live?.transport !== 'http') throw new Error('missing live peer');
  expect(live.headers.get('Authorization')).toBe('Bearer synthetic-live');
  const second = await manager.stageAccount(h.ids.next('acc'), f.request, async () => true, signal);
  expect(h.db.write((tx) => second.commit(tx, id))).toEqual({ serverId: server, created: false });
  await second.close();
  expect(f.count()).toBe(1);
  expect(h.onInvalidate).toHaveBeenCalledWith(server);
});
it('L16 §4: a failed preview, closed preview or failed adoption cannot publish a server', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  await expect(
    f.manager.stageAccount(
      f.id,
      f.request,
      async () => {
        throw new Error('fixture');
      },
      signal,
    ),
  ).rejects.toThrow();
  const rollback = await f.create();
  f.insert();
  expect(() =>
    f.h.db.write((tx) => {
      rollback.commit(tx, f.id);
      throw new Error('fixture');
    }),
  ).toThrow('fixture');
  await rollback.close();
  expect(() => f.h.db.write((tx) => rollback.commit(tx, f.id))).toThrow();
  expect(f.count()).toBe(0);
});
it('L15 §5.2 revalidates the catalogue URL on every new lease before dialing', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  f.insert();
  const candidate = await f.create();
  const { serverId: server } = f.h.db.write((tx) => candidate.commit(tx, f.id));
  await candidate.close();
  f.request.draft.url = 'https://different.test/mcp';
  await expect(f.manager.acquire(server, 'use')).rejects.toMatchObject({ code: 'mcp.hash_stale' });
  expect(f.h.peers).toHaveLength(1);
});
it('L16 §5.2 gives a local server its fixed variables, which are no secrets and stay readable', async ({
  onTestFinished,
}) => {
  const f = await fixture();
  onTestFinished(f.close);
  const { id, h, manager } = f;
  const script = join(h.home, 'variables.cjs');
  const print = 'process.stderr.write([process.env.FIXED, process.env.PRIVATE].join() + "\\n")';
  await writeFile(script, `${print}; process.stdin.resume();`);
  const request: AccountBinding = {
    draft: {
      name: 'candidate',
      transport: 'stdio',
      scope: { kind: 'workspace' },
      launch: { kind: 'binary', command: process.execPath },
      args: [script],
      env: [{ key: 'PRIVATE' }],
    },
    headers: new Headers(),
    env: { PRIVATE: 'synthetic-private' },
    settings: { FIXED: 'true-and-public' },
  };
  const candidate = await manager.stageAccount(id, request, async () => true, signal);
  await vi.waitFor(async () => {
    const files = await readdir(h.logs);
    const text = (
      await Promise.all(files.map((file) => readFile(join(h.logs, file), 'utf8')))
    ).join();
    expect(text).toContain('true-and-public');
    expect(text).not.toContain('synthetic-private');
  });
  await candidate.close();
});
