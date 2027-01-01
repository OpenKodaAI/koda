import { expect, it } from 'vitest';
import type { PostgresOptions } from '@koda/contracts/entities/integrations';
import { mockTransport } from './transport';
import { refusal } from './m6-local';

it('L16 AC 28 binds the private PostgreSQL form to the reviewed host, port and TLS mode', async () => {
  const backend = await mockTransport('empty');
  try {
    const { integrations: api, secrets } = backend.client;
    const id = 'postgres';
    const method = 'connection-string';
    const mode = { kind: 'new' } as const;
    const form = async (value: string) => {
      const {
        value: { requestId },
      } = await secrets.createForm({
        purposeKey: 'integrations.connect',
        target: { kind: 'integration-connect', id },
        fields: [
          {
            name: 'connectionString',
            kind: 'secret',
            label: 'Connection',
            required: true,
            secretKind: 'api-key',
          },
        ],
      });
      await secrets.submitRequested({ requestId, value });
      return requestId;
    };
    const connect = async (
      secretFormId: string,
      postgres: PostgresOptions = {},
      accountId?: string,
    ) => {
      const { value } = await api.startConnect({
        id,
        method,
        mode: accountId ? { kind: 'reconnect', accountId } : mode,
        input: { postgres, secretFormId },
      });
      const events = [];
      for await (const frame of await api.connectFlow(value))
        if (frame.type === 'items') events.push(...frame.items);
      return events.at(-1);
    };
    expect(await api.connectMethods({ id, mode })).toContainEqual(
      expect.objectContaining({ type: method, available: true }),
    );
    const fixture = 'postgresql://fixture_reader@db.example.test:5433/fixture_only';
    const risk = { host: 'db.example.test', port: 5433, tls: 'require' } as const;
    for (const mismatch of [
      undefined,
      { ...risk, host: 'other.example.test' },
      { ...risk, port: 5432 },
    ]) {
      expect(await connect(await form(fixture), { tls: 'require', risk: mismatch })).toMatchObject({
        state: 'failed',
        error: { code: 'rpc.invalid_input' },
      });
    }
    expect(await connect(await form(fixture + '?sslmode=disable'))).toMatchObject({
      state: 'failed',
    });
    expect((await api.get({ id })).accounts).toEqual([]);
    const requestId = await form(fixture);
    expect(await connect(requestId, { tls: 'require', risk, timeoutSeconds: 13 })).toMatchObject({
      state: 'completed',
    });
    await refusal(connect(requestId), 'secure_form.answered');
    const [row] = (await api.get({ id })).accounts;
    if (!row) throw new Error('Missing PostgreSQL account');
    expect(row.postgres).toEqual({ roleCanWrite: null, tls: 'require', timeoutSeconds: 13 });
    expect(JSON.stringify(row)).not.toContain('fixture_reader');
    expect(JSON.stringify(row)).not.toContain('fixture_only');
    expect(
      await connect(await form(fixture.replace('fixture_reader', 'other')), {}, row.id),
    ).toMatchObject({ state: 'failed', error: { code: 'integrations.account_mismatch' } });
    expect(await connect(await form(fixture), {}, row.id)).toMatchObject({
      state: 'completed',
      accountId: row.id,
    });
    expect((await api.get({ id })).accounts[0]?.postgres).toEqual({
      roleCanWrite: null,
      tls: 'verify-full',
      timeoutSeconds: 30,
    });
    expect(await connect(await form('postgresql://fixture_reader@127.0.0.1/test'))).toMatchObject({
      state: 'completed',
    });
    expect((await api.get({ id })).accounts.find((a) => a.id !== row.id)?.postgres?.tls).toBe(
      'disable',
    );
  } finally {
    await backend.close();
  }
});
