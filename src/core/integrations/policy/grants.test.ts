import { afterEach, beforeEach, expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../../db/testing';
import { KodaError } from '../../kernel';
import type { Secrets } from '../../secrets';
import { bootPolicy, seed } from './testing';
import { grantCommands } from './grants';
import type { GrantDeps } from './ports';

const local = { principal: 'local-desktop', clientId: 'desk' } as const;
const device = { principal: 'device:dev_01JF0000000000000000000000', clientId: 'other' } as const;
const id = 'linear';
let t: ReturnType<typeof migratedTestDb>, secrets: Secrets, agentId: string, a: string, b: string;
let deps: GrantDeps;
let api: ReturnType<typeof grantCommands>;
let passphrase: string;
async function boot() {
  ({ deps, secrets } = await bootPolicy(t));
  api = grantCommands(deps);
}
beforeEach(async () => {
  t = migratedTestDb();
  seed(t);
  passphrase = t.ids.ulid();
  agentId = seedToolRun(t).agentId;
  a = t.ids.next('acc');
  b = t.ids.next('acc');
  t.db.write(({ conn }) => {
    const add = conn.prepare(
      "insert into integration_accounts(id,integration_id,external_id,name,handle,is_default,connected_at,auth_method) values(?,?,?,'Ada','ada',?,0,'token')",
    );
    add.run(a, id, a, 1);
    add.run(b, id, b, 0);
  });
  await boot();
  await secrets.vault.setup({ method: 'passphrase', passphrase }, 'local-desktop');
  await secrets.rowMac.load();
});
afterEach(() => {
  secrets.close();
  t.close();
});
const set = (access: 'read' | 'write' | 'off', askFirst = true) =>
  api.setAgentAccess({ id, agentId, access, askFirst }, local);
const link = (accountId: string, agentIds: string[]) =>
  api.setAccountAgents({ id, accountId, agentIds }, local);
it('L16 AC 8 links default only, off unlinks all and relinking starts at read', async () => {
  await set('write', false);
  expect(api.membership(id, a)?.agentIds).toEqual([agentId]);
  await link(b, [agentId]);
  await set('off');
  expect([a, b].map((x) => api.membership(id, x)?.agentIds)).toEqual([[], []]);
  await link(b, [agentId]);
  expect(api.grant(id, agentId)).toMatchObject({ access: 'read', askFirst: true });
  expect(api.membership(id, a)?.agentIds).toEqual([]);
  await link(b, []);
  expect(api.grant(id, agentId)?.access).toBe('off');
  await set('read');
  expect(api.membership(id, a)?.agentIds).toEqual([agentId]);
});
it('L16 AC 15, L16 AC 26 and L16 AC 33 recheck device access including reply exception at commit', async () => {
  await set('write', false);
  const next = { id, agentId, access: 'read' as const, askFirst: true };
  await api.setAgentAccess(next, device);
  const denied = { code: 'rpc.forbidden', messageRef: { params: { reason: 'local_only' } } };
  for (const change of [{ access: 'write' as const }, { askFirst: false }, { replyInPlace: true }])
    await expect(api.setAgentAccess({ ...next, ...change }, device)).rejects.toMatchObject(denied);
  await expect(
    api.setAgentAccess({ ...next, access: 'off', replyInPlace: true }, device),
  ).rejects.toMatchObject(denied);
  await expect(
    api.setAccountAgents({ id, accountId: b, agentIds: [agentId] }, device),
  ).rejects.toMatchObject(denied);
  await api.setAccountAgents({ id, accountId: a, agentIds: [] }, device);
  expect(api.grant(id, agentId)?.access).toBe('off');
});
it('L16 AC 22 rejects replay and unsigned grants on read and at load', async () => {
  await set('write', false);
  const conn = t.db.conn;
  const mac = conn.prepare('select mac from integration_grants').pluck().get();
  expect(mac).not.toBe('unsigned');
  await set('read');
  conn.prepare("update integration_grants set access='write',ask_first=0,mac=?").run(mac);
  expect(api.grant(id, agentId)?.access).toBe('off');
  await secrets.rowMac.load();
  conn.prepare("update integration_grants set access='write',ask_first=0,mac='unsigned'").run();
  secrets.close();
  await boot();
  await secrets.vault.unlock({ passphrase }, 'local-desktop');
  await secrets.rowMac.load();
  expect(conn.prepare('select * from integration_grants').get()).toMatchObject({
    access: 'off',
    ask_first: 1,
    mac: expect.not.stringMatching(/^unsigned$/),
  });
  expect(conn.prepare("select 1 from events where name='row_mac.invalid'").get()).toBeTruthy();
});
it('L16 AC 22 refuses locked widening but merges ask-first at unlock', async () => {
  await set('read', false);
  secrets.close();
  await boot();
  expect(api.grant(id, agentId)?.access).toBe('off');
  await expect(set('write')).rejects.toMatchObject({ code: 'vault.locked' });
  await set('read', true);
  expect(
    t.db.conn.prepare("select 1 from guardrail_narrowings where col='ask_first'").get(),
  ).toBeTruthy();
  await secrets.vault.unlock({ passphrase }, 'local-desktop');
  await secrets.rowMac.load();
  expect(api.grant(id, agentId)).toMatchObject({ access: 'read', askFirst: true });
});
it('L16 AC 8 rolls back stale changes and disconnect retires only the last link', async () => {
  await set('read');
  await link(b, [agentId]);
  const cut = (key: string) =>
    api.removeAccount(id, key, 'local-desktop', (tx) =>
      tx.conn.prepare('delete from integration_accounts where id=?').run(key),
    );
  await cut(a);
  expect(api.grant(id, agentId)?.access).toBe('read');
  await expect(
    api.removeAccount(id, b, 'local-desktop', () => {
      throw new KodaError('db.conflict');
    }),
  ).rejects.toMatchObject({ code: 'db.conflict' });
  expect(api.grant(id, agentId)?.access).toBe('read');
  await cut(b);
  expect(api.grant(id, agentId)).toBeUndefined();
});
it('L16 AC 8 preserves concurrent changes while waiting for an anchor', async () => {
  const prepare = deps.signing.prepare;
  deps.signing.prepare = async (changes) => {
    const ticket = await prepare(changes);
    t.db.conn.prepare('update integration_accounts set is_default=0 where id=?').run(a);
    t.db.conn.prepare('update integration_accounts set is_default=1 where id=?').run(b);
    return ticket;
  };
  await expect(set('read')).rejects.toMatchObject({ code: 'db.conflict' });
  expect(api.grant(id, agentId)).toBeUndefined();
  expect(api.membership(id, b)?.agentIds).toEqual([]);
});
it('L16 AC 26 removing one link while locked retains its sibling', async () => {
  await set('read');
  await link(b, [agentId]);
  secrets.close();
  await boot();
  await api.setAccountAgents({ id, accountId: b, agentIds: [] }, device);
  expect(api.membership(id, a)?.agentIds).toEqual([agentId]);
  await secrets.vault.unlock({ passphrase }, 'local-desktop');
  await secrets.rowMac.load();
  expect(api.grant(id, agentId)?.access).toBe('read');
});
it('L16 AC 8 repeated access is idempotent and a second agent cannot share a bridge', async () => {
  await set('read');
  const first = t.db.conn.prepare('select mac from integration_grants').pluck().get();
  await set('read');
  expect(t.db.conn.prepare('select mac from integration_grants').pluck().get()).toBe(first);
  t.db.conn.prepare("update integration_accounts set integration_id='telegram'").run();
  const second = seedToolRun(t).agentId;
  await expect(
    api.setAccountAgents({ id: 'telegram', accountId: a, agentIds: [agentId, second] }, local),
  ).rejects.toMatchObject({ code: 'integrations.bridge_single_agent' });
});

it('L10 AC 4 and L10 AC 6 preserve account-specific grants across edits and copies without inheriting unrelated links', async () => {
  const { agentGrants } = await import('./agents');
  const grants = agentGrants(deps);
  const target = seedToolRun(t).agentId;
  await link(b, [agentId]);
  const edit = grants.plan(
    agentId,
    [{ integrationId: id, access: 'write', requiresApproval: false }],
    local.principal,
  );
  await edit.prepare(false);
  t.db.write((tx) => edit.apply(tx, null));
  expect(grants.list(agentId)).toEqual([
    { integrationId: id, access: 'write', requiresApproval: false },
  ]);
  const copy = grants.plan(target, grants.list(agentId), local.principal, agentId);
  await copy.prepare(false);
  t.db.write((tx) => copy.apply(tx, null));
  expect(grants.list(target)).toEqual(grants.list(agentId));
  expect(api.membership(id, a)?.agentIds).toEqual([]);
  expect(api.membership(id, b)?.agentIds).toContain(target);
  const stale = grants.plan(
    target,
    [{ integrationId: id, access: 'read', requiresApproval: true }],
    local.principal,
  );
  await set('off');
  await link(b, []);
  await stale.prepare(false);
  expect(() => t.db.write((tx) => stale.apply(tx, null))).toThrow(
    expect.objectContaining({ code: 'db.conflict' }),
  );
});
