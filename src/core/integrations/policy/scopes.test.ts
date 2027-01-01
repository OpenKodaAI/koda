import { beforeEach, afterEach, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { createEventStore, createKernelMeta } from '../../db';
import { createDomainBus, KodaError } from '../../kernel';
import { createSecrets, type Secrets } from '../../secrets';
import { createIntegrationCatalogue, integrationViews } from '../catalogue';
import { scopeCommands } from './scopes';
import { credentialCommands } from './credential';
let t: ReturnType<typeof migratedTestDb>, secrets: Secrets;
let a: string, b: string;
const local = { principal: 'local-desktop', clientId: 'desk' } as const;
const device = { principal: 'device:dev_01JF0000000000000000000000', clientId: 'device' } as const;
const catalogue = createIntegrationCatalogue();
const fixture = () => ({
  ...t,
  events: createEventStore(t),
  catalogue,
  bus: createDomainBus(),
  view: (key: string) => integrationViews(catalogue, new Map()).find((x) => x.id === key)!,
});
beforeEach(() => {
  t = migratedTestDb();
  a = t.ids.next('acc');
  b = t.ids.next('acc');
  const add = t.db.conn.prepare(
    "insert into integration_accounts(id,integration_id,external_id,name,handle,is_default,connected_at,auth_method,granted_scopes) values(?,'slack',?,'Ada','ada',?,0,'oauth-mcp',?)",
  );
  add.run(a, a, 1, 'chat:write');
  add.run(b, b, 0, 'chat:write-extra');
});
afterEach(() => {
  secrets?.close();
  t.close();
});
it('L16 AC 9 and L16 AC 15 compare exact OAuth tokens and invalidate affected accounts only', async () => {
  const api = scopeCommands(fixture());
  t.db.conn
    .prepare(
      "insert into integration_scope_policy(integration_id,scope_id,enabled) values('slack','unknown',1)",
    )
    .run();
  expect(() => api.scopeEnabled('slack', 'unknown')).toThrow(
    expect.objectContaining({ code: 'integrations.scope_missing' }),
  );
  t.db.conn.prepare("delete from integration_scope_policy where scope_id='unknown'").run();
  const command = { id: 'slack', scopeId: 'chat:write', enabled: true };
  await expect(api.setScopeEnabled(command, device)).rejects.toMatchObject({
    code: 'rpc.forbidden',
  });
  expect(api.scopeEnabled('slack', 'chat:write')).toBe(false);
  const res = await api.setScopeEnabled(command, local);
  expect(res.value.reconsent).toEqual([b]);
  expect(api.scopeEnabled('slack', 'chat:write')).toBe(true);
  expect(
    t.db.conn
      .prepare(
        "select id from integration_accounts where status='expired' and status_reason='missing_scope'",
      )
      .pluck()
      .all(),
  ).toEqual([b]);
  await api.setScopeEnabled(command, local);
  expect(
    t.db.conn
      .prepare("select count(*) from events where name='integration.account_expired'")
      .pluck()
      .get(),
  ).toBe(1);
  await api.setScopeEnabled({ ...command, enabled: false }, device);
  expect(api.scopeEnabled('slack', 'chat:write')).toBe(false);
  expect(t.db.conn.prepare('select * from integration_scope_policy').all()).toEqual([]);
});
it('L16 AC 9 keeps a restored account first for reconsent without repeating its expiry', async () => {
  const api = scopeCommands(fixture());
  t.db.conn
    .prepare(
      "update integration_accounts set granted_scopes='',status='expired',status_reason='secrets_unreadable' where id=?",
    )
    .run(a);
  const result = await api.setScopeEnabled(
    { id: 'slack', scopeId: 'chat:write', enabled: true },
    local,
  );
  expect(result.value.reconsent).toEqual([a, b]);
  expect(
    t.db.conn
      .prepare('select status_reason from integration_accounts order by is_default desc')
      .pluck()
      .all(),
  ).toEqual(['secrets_unreadable', 'missing_scope']);
  expect(
    t.db.conn
      .prepare("select count(*) from events where name='integration.account_expired'")
      .pluck()
      .get(),
  ).toBe(1);
});

it('L16 AC 29 binds the verified form to its own owner, rejects mismatches and clears only that owner', async () => {
  const events = createEventStore(t);
  secrets = createSecrets({
    ...t,
    events,
    meta: createKernelMeta(t),
    platform: 'linux',
    dataDir: t.dir,
    homeDir: async () => t.dir,
    keyWrapper: undefined,
    bridge: {
      call: async () => {
        throw new KodaError('core.no_host');
      },
    },
    scryptCost: { N: 1024, r: 8, p: 1 },
  });
  await secrets.api.vaultSetup({ method: 'passphrase', passphrase: t.ids.ulid() }, local.principal);
  const form = await secrets.api.createForm(
    {
      purposeKey: 'integration.api',
      fields: [
        { name: 'token', label: 'Token', kind: 'secret', required: true, secretKind: 'api-key' },
      ],
      target: { kind: 'integration-connect' },
    },
    local.principal,
  );
  const secretFormId = form.value.requestId;
  await secrets.api.submitForm(
    { requestId: secretFormId, values: { token: t.ids.ulid() } },
    local.principal,
  );
  const id = 'linear';
  t.db.conn.prepare('update integration_accounts set integration_id=?').run(id);
  let externalId = b;
  const api = credentialCommands({
    ...fixture(),
    secrets: secrets.store,
    probeApi: async () => ({
      externalId,
      scopes: ['issues:read'],
      allowedOrigins: ['https://example.test'],
    }),
  });
  const input = { id, accountId: a, secretFormId };
  await expect(api.setApiCredential(input, device)).rejects.toMatchObject({
    code: 'rpc.forbidden',
  });
  await expect(api.setApiCredential(input, local)).rejects.toMatchObject({
    code: 'integrations.api_credential_invalid',
  });
  t.db.conn
    .prepare("update secure_forms set purpose_key='integrations.apiCredential' where id=?")
    .run(secretFormId);
  await expect(api.setApiCredential(input, local)).rejects.toMatchObject({
    code: 'integrations.api_credential_wrong_account',
  });
  externalId = a;
  await expect(
    api.setApiCredential(input, { ...local, signal: AbortSignal.abort() }),
  ).rejects.toMatchObject({ code: 'rpc.cancelled' });
  const pending = api.setApiCredential(input, local);
  t.db.conn.prepare("update integration_accounts set status='expired' where id=?").run(a);
  await expect(pending).rejects.toMatchObject({ code: 'db.conflict' });
  t.db.conn.prepare("update integration_accounts set status='connected' where id=?").run(a);
  const moved = api.setApiCredential(input, local);
  t.db.conn
    .prepare("update secrets set owner_kind='account',owner_id=? where owner_kind is null")
    .run(b);
  await expect(moved).rejects.toMatchObject({ code: 'integrations.api_credential_invalid' });
  t.db.conn.prepare('update secrets set owner_kind=null,owner_id=null where owner_id=?').run(b);
  expect((await api.setApiCredential(input, local)).value).toEqual({
    ok: true,
    apiScopes: ['issues:read'],
  });
  expect(() => api.requireApiScopes(id, a, ['issues'])).toThrow();
  api.requireApiScopes(id, a, ['issues:read']);
  const query = t.db.conn
    .prepare("select count(*) from secrets where owner_kind='account' and owner_id=?")
    .pluck();
  expect(query.get(a + ':api')).toBe(1);
  t.db.conn.prepare('update secrets set owner_id=? where owner_id=?').run(b, a + ':api');
  expect(() => api.requireApiScopes(id, a, [])).toThrow();
  t.db.conn.prepare('update secrets set owner_id=? where owner_id=?').run(a + ':api', b);
  await api.setApiCredential({ ...input, secretFormId: null }, local);
  expect(query.get(a + ':api')).toBe(0);
  expect(() => api.requireApiScopes(id, a, [])).toThrow();
});
