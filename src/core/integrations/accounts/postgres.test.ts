import { expect, it, vi } from 'vitest';
import { caller, f } from '../../../../test/fixtures/mcp-oauth/harness';
import { canonicalRow } from '../../secrets';
import { KodaError } from '../../kernel';
import { fixture, run } from './fixture';
import { createIntegrationCatalogue } from '../catalogue';
import type { PostgresOptions } from '@koda/contracts/entities/integrations';
import type { AccountContext } from './ports';

function setup() {
  const { deps, accounts } = fixture();
  const { secrets } = f.deps;
  const { vault } = secrets;
  const { conn } = deps.db;
  deps.catalogue = createIntegrationCatalogue({ delivery: 'm6' });
  deps.signing = {
    unlocked: () => vault.state() === 'unlocked',
    prepare: (changes) => vault.prepareCovered(changes),
    effective(table, key) {
      const row = conn.prepare('SELECT * FROM integration_postgres WHERE account_id=?').get(key) as
        Record<string, string | number | null> | undefined;
      return row && vault.effectiveCovered(table, row);
    },
    macOf(table, key, values, tx, ticket) {
      const entry = secrets.coveredRows.get(table)!;
      return vault.rowMac(
        table,
        key,
        canonicalRow(entry, { account_id: key, ...values }),
        tx,
        ticket,
      );
    },
  };
  const identity = vi.fn(async (ctx: AccountContext) => {
    const c = ctx.postgres?.connection;
    if (!c) throw new KodaError('integrations.not_connected');
    return {
      name: c.database,
      handle: c.user,
      externalId: JSON.stringify([c.user, c.host, c.port, c.database]),
      roleCanWrite: false,
    };
  });
  const retire = vi.fn();
  deps.postgres = { definitions: () => [], identity, execute: vi.fn(), retire, close: vi.fn() };
  async function add(user: string, postgres?: PostgresOptions, accountId?: string) {
    const {
      value: { requestId },
    } = await secrets.api.createForm(
      {
        purposeKey: 'integrations.connect',
        target: { kind: 'integration-connect', id: 'postgres' },
        fields: [
          {
            name: 'connectionString',
            label: 'Connection',
            kind: 'secret',
            required: true,
            secretKind: 'api-key',
          },
        ],
      },
      caller.principal,
    );
    await secrets.api.submitForm(
      { requestId, value: 'postgresql://' + user + ':fake-fixture@db.test/team' },
      caller.principal,
    );
    return run(accounts, {
      id: 'postgres',
      method: 'connection-string',
      mode: accountId ? { kind: 'reconnect', accountId } : { kind: 'new' },
      input: { postgres, secretFormId: requestId },
    });
  }
  return { deps, accounts, conn, identity, retire, add };
}
it('L16 AC 28 secure form, covered transport, exact endpoint, revocation, rotation and tampering', async () => {
  const { deps, accounts, conn, identity, retire, add } = setup();
  const risk = { host: 'db.test', port: 5432, tls: 'require' } as const;
  expect(await add('reader', { tls: 'require' })).toMatchObject({ state: 'failed' });
  expect(identity).not.toHaveBeenCalled();
  const result = await add('reader', { tls: 'require', risk, timeoutSeconds: 13 });
  expect(result).toMatchObject({ state: 'completed' });
  if (result?.state !== 'completed') return;
  const { accountId } = result;
  expect(accounts.account('postgres', accountId).postgres).toEqual({
    tls: 'require',
    timeoutSeconds: 13,
    roleCanWrite: false,
  });
  const ctx = await accounts.nativeContext(accountId);
  expect(ctx.postgres?.connection.host).toBe('db.test');
  expect(ctx.fields).toBeUndefined();
  const stored = () => conn.prepare('select * from integration_postgres').all();
  expect(JSON.stringify(stored())).not.toContain('fake-fixture');
  expect(
    conn.prepare('SELECT allowed_origins FROM secrets WHERE owner_id=?').pluck().get(accountId),
  ).toBe('["postgresql://db.test:5432"]');
  deps.policy.scopeEnabled = () => false;
  expect(() => ctx.postgres?.authorize('write')).toThrow('integrations.scope_missing');
  expect(await add('other', {}, accountId)).toMatchObject({
    state: 'failed',
    error: { code: 'integrations.account_mismatch' },
  });
  expect(ctx.signal?.aborted).toBe(false);
  expect(await add('reader', {}, accountId)).toMatchObject({ state: 'completed' });
  expect(ctx.signal?.aborted).toBe(true);
  expect(accounts.account('postgres', accountId).postgres?.tls).toBe('verify-full');
  const fresh = await accounts.nativeContext(accountId);
  deps.db.write(({ conn }) => conn.prepare("UPDATE integration_postgres SET tls='disable'").run());
  expect(() => fresh.postgres?.authorize('identity')).toThrow();
  await expect(accounts.nativeContext(accountId)).rejects.toBeDefined();
  expect(accounts.account('postgres', accountId).postgres).toBeUndefined();
  await accounts.disconnectAccount({ id: 'postgres', accountId }, caller);
  expect(retire).toHaveBeenCalledWith(accountId);
  expect(stored()).toEqual([]);
  expect(conn.prepare('select 1 from secrets where owner_id=?').get(accountId)).toBeUndefined();
  await accounts.close();
});

it('L16 AC 28 a rejected login expires only that credential and leaves no SQL or password in activity', async () => {
  const { accounts, add, conn, identity } = setup();
  const a = await add('reader');
  const b = await add('writer');
  expect([a?.state, b?.state]).toEqual(['completed', 'completed']);
  if (a?.state !== 'completed' || b?.state !== 'completed') return;
  const input = { integrationId: 'postgres', accountId: a.accountId, tool: 'query' };
  await expect(
    accounts.withActivity(input, async () => {
      throw new KodaError('integrations.account_expired');
    }),
  ).rejects.toMatchObject({ code: 'integrations.account_expired' });
  expect(identity).toHaveBeenCalledTimes(2);
  expect(accounts.account('postgres', a.accountId).status).toBe('expired');
  expect(accounts.account('postgres', b.accountId).status).toBe('connected');
  expect(JSON.stringify(conn.prepare('SELECT * FROM integration_activity').all())).not.toContain(
    'fake-fixture',
  );
  await accounts.close();
});
