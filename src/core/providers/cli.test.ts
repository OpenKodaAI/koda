import { expect, it, vi, onTestFinished } from 'vitest';
import { migratedTestDb } from '../db/testing';
import { providersHarness } from './test-harness';
import type { CliAccess } from './ports';

it('L04 AC 20 L05 AC 14 subscription models come from the CLI and auth expiry never calls provider-net', async () => {
  const t = migratedTestDb();
  const h = providersHarness(t),
    p = h.providers;
  p.start({ safeMode: false });
  onTestFinished(async () => {
    p.stop();
    await p.settled();
    t.close();
  });
  const caller = { principal: 'local-desktop', clientId: 'desktop' } as const;
  const connection = p.directory.connections().find((c) => c.brand === 'openai');
  if (!connection) throw new Error('seed missing');
  const id = t.ids.next('crd'),
    connectionId = connection.id;
  t.db.conn
    .prepare(
      "insert into provider_credentials (id,connection_id,kind,label,runtime,status,created_at,updated_at) values(?,?,'cli','Login','codex','ok',0,0)",
    )
    .run(id, connectionId);
  t.db.conn
    .prepare('update provider_connections set default_credential_id=? where id=?')
    .run(id, connectionId);
  const expired = vi.fn(),
    remove = vi.fn(),
    probe = vi.fn<CliAccess['probe']>(async () => ({
      signedIn: true,
      models: 1,
      listing: [{ slug: 'test', efforts: ['low', 'high'], defaultEffort: 'high' }],
    }));
  const cli: CliAccess = {
    probe,
    expired,
    remove,
    quota: async () => [{ key: 'primary', used: 1, resetsAt: null }],
    login: vi.fn(),
    addAgent: vi.fn(),
    bind: vi.fn(),
  };
  p.attachCli(cli);
  expect(p.facade.list({}, caller).find((row) => row.id === connectionId)).toMatchObject({
    usage: [],
    usageState: 'unknown',
    auth: 'subscription',
  });
  const net = vi.spyOn(h.net.net, 'listModels');
  expect((await p.facade.syncModels({ connectionId }, caller)).value.added).toBe(1);
  expect(p.directory.models(connectionId)[0]?.profile).toMatchObject({
    runtime: 'codex',
    efforts: ['low', 'high'],
    defaultEffort: 'high',
  });
  expect((await p.facade.test({ credentialId: id }, caller)).value).toMatchObject({
    ok: true,
    models: 1,
  });
  expect(net).not.toHaveBeenCalled();
  const report = await p.facade.refreshUsage({ connectionId }, caller);
  expect(report.value[0]?.used).toBe(0.01);
  p.recordAuthFailure(id);
  expect(expired).toHaveBeenCalledWith(id);
  p.facade.removeCredential({ id }, caller);
  expect(remove).toHaveBeenCalledOnce();
});
