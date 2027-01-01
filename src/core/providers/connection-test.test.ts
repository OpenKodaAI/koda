import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { KodaError } from '../kernel';
import { providersHarness } from './test-harness';

const LOCAL = { principal: 'local-desktop' as const };

let db: MigratedTestDb;
let h: ReturnType<typeof providersHarness>;

beforeEach(() => {
  db = migratedTestDb();
  h = providersHarness(db);
  h.providers.start({ safeMode: false });
});
afterEach(async () => {
  h.providers.stop();
  await h.providers.settled();
  db.close();
});

const f = () => h.providers.facade;
const openai = () => {
  const row = f()
    .list({}, LOCAL)
    .find((p) => p.brand === 'openai');
  if (!row) throw new Error('no openai row');
  return row;
};
const credentialStatus = (id: string) =>
  db.db.conn
    .prepare('select status, last_error from provider_credentials where id = ?')
    .get(id) as { status: string; last_error: string | null };
const storedEvents = (name: string) =>
  db.db.conn.prepare('select payload from events where name = ?').pluck().all(name) as string[];

async function addTested() {
  const conn = openai();
  const cred = f().addCredential(
    {
      connectionId: conn.id,
      kind: 'api-key',
      label: 'Main',
      secretFormId: h.vault.form('sk-proj-0123456789abcdef'),
    },
    LOCAL,
  ).value;
  await h.providers.settled();
  return { conn, cred };
}

describe('connection test (L04 §4.1, §5.5)', () => {
  it('L04 AC 2: a 401 yields auth_failed and the credential becomes error; 200 yields ok', async () => {
    const connected: string[] = [];
    const disconnected: string[] = [];
    h.bus.on('provider.connected', (e) => connected.push(e.providerId));
    h.bus.on('provider.disconnected', (e) => disconnected.push(e.providerId));

    // The system test after the key save passes (fake: 200 with 3 models).
    const { conn, cred } = await addTested();
    expect(credentialStatus(cred.id).status).toBe('ok');
    expect(openai().status).toBe('connected');
    expect(connected).toEqual([conn.id]);

    h.net.state.probe = () => {
      throw new KodaError('provider.auth_failed');
    };
    const failed = await f().test({ credentialId: cred.id }, LOCAL);
    expect(failed.value).toMatchObject({ ok: false, error: { code: 'provider.auth_failed' } });
    expect(credentialStatus(cred.id)).toEqual({
      status: 'error',
      last_error: 'provider.auth_failed',
    });
    expect(openai().status).toBe('error');
    expect(disconnected).toEqual([conn.id]);
    expect(storedEvents('provider.credential_failed')).toHaveLength(1);

    h.net.state.probe = () => ({ latencyMs: 87, models: 5 });
    const passed = await f().test({ credentialId: cred.id }, LOCAL);
    expect(passed.value).toEqual({ ok: true, latencyMs: 87, models: 5 });
    expect(credentialStatus(cred.id).status).toBe('ok');
    expect(
      f()
        .list({}, LOCAL)
        .find((p) => p.id === conn.id)?.credentials[0],
    ).toMatchObject({
      status: 'ok',
      latencyMs: 87,
    });
  });

  it('L04 AC 3: a transient 503 on an ok credential does not change its status', async () => {
    const { cred } = await addTested();
    const before = f().list({}, LOCAL);
    for (const code of [
      'provider.overloaded',
      'provider.timeout',
      'provider.unreachable',
    ] as const) {
      h.net.state.probe = () => {
        throw new KodaError(code);
      };
      const result = await f().test({ credentialId: cred.id }, LOCAL);
      expect(result.value).toMatchObject({ ok: false, error: { code } });
      expect(credentialStatus(cred.id).status).toBe('ok');
    }
    expect(openai().status).toBe(before.find((p) => p.brand === 'openai')?.status);
    expect(storedEvents('provider.credential_failed')).toHaveLength(0);
  });

  it('L04 §4.1/§4.2: a transient failure leaves an untested credential untested', async () => {
    h.net.state.probe = () => {
      throw new KodaError('provider.timeout');
    };
    const { cred } = await addTested();
    expect(credentialStatus(cred.id).status).toBe('untested');
    expect(openai().status).toBe('disconnected');
    // A non-transient failure is a verdict on the key: error.
    h.net.state.probe = () => {
      throw new KodaError('provider.billing');
    };
    await f().test({ credentialId: cred.id }, LOCAL);
    expect(credentialStatus(cred.id).status).toBe('error');
  });

  it('a draft test sends the form reference, never a value, and stores nothing', async () => {
    const form = h.vault.form('sk-proj-draft-0123456789');
    const result = await f().test(
      { draft: { brand: 'openai', kind: 'api-key', secretFormId: form } },
      LOCAL,
    );
    expect(result.value).toMatchObject({ ok: true });
    const call = h.net.calls.find((c) => c.method === 'probe');
    expect(call?.target).toMatchObject({ connectionId: null, brand: 'openai' });
    expect(call?.target?.secret).toMatch(/^secret:\/\//);
    expect(JSON.stringify(h.net.calls)).not.toContain('sk-proj-draft');
    expect(db.db.conn.prepare('select count(*) from provider_credentials').pluck().get()).toBe(0);
  });

  it('a vendor failure that is not a KodaError becomes provider.bad_response', async () => {
    const { cred } = await addTested();
    h.net.state.probe = () => {
      throw new Error('vendor said: sk-proj-0123456789abcdef');
    };
    const result = await f().test({ credentialId: cred.id }, LOCAL);
    expect(result.value).toMatchObject({ ok: false, error: { code: 'provider.bad_response' } });
    expect(JSON.stringify(result)).not.toContain('sk-proj');
  });

  it('R5732: a failure names the connection and the host that were asked', async () => {
    const { conn, cred } = await addTested();
    h.net.state.probe = () => {
      throw new KodaError('provider.timeout');
    };
    const { value } = await f().test({ credentialId: cred.id }, LOCAL);
    const params = !value.ok && value.error.message.params;
    expect(params).toMatchObject({ provider: conn.name });
    expect(String(params && params.host)).toMatch(/^[a-z0-9.:-]+$/);
  });

  it('a locked vault shows the credential as error vault.locked without a test', async () => {
    const { cred } = await addTested();
    h.vault.lock();
    expect(openai().credentials.find((c) => c.id === cred.id)).toMatchObject({
      status: 'error',
      lastError: 'vault.locked',
    });
    expect(openai().status).toBe('error');
  });
});
