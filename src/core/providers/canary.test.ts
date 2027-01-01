import { Buffer } from 'node:buffer';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import {
  createInProcessClient,
  fakeHostBridge,
  openTestCore,
  testKeyWrapper,
} from '../api/testing';

/**
 * The provider-key canary (L04 AC 1; breakdown §4.1 rule 1): a key typed into the Secure Form goes
 * through every package-B procedure over the real router and interceptor. Afterwards no RPC
 * result, error, log line, event, change-feed row or database byte holds it; the views carry only
 * the vault's hint.
 */

const KEY = 'sk-ant-api03-PROVIDERCANARY-0123456789abcdefWXYZ';
const KEY2 = 'sk-proj-PROVIDERCANARY2-9876543210zyxwv';

let t: ReturnType<typeof openTestCore> | undefined;
afterEach(() => {
  t?.close();
  t = undefined;
});

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

describe('provider key canary (L04 §7)', () => {
  it('L04 AC 1: a key saved through the Secure Form appears only as a mask, nowhere else', async () => {
    t = openTestCore({}, undefined, {
      ports: {
        hostBridge: fakeHostBridge({ 'os.confirm': () => ({ confirmed: true }) }),
        keyWrapper: testKeyWrapper(),
      },
    });
    const client = createInProcessClient(t.core);
    const results: unknown[] = [];
    const errors: unknown[] = [];
    const keep = <T>(value: T): T => {
      results.push(value);
      return value;
    };
    const fail = async (call: Promise<unknown>) => {
      try {
        keep(await call);
      } catch (error) {
        errors.push(toKodaError(error).toJSON(), String(error));
      }
    };
    const formWith = async (value: string) => {
      const form = keep(
        await client.secrets.createForm({
          purposeKey: 'providers.add.title',
          fields: [
            { name: 'key', label: 'Key', kind: 'secret', required: true, secretKind: 'api-key' },
          ],
          target: { kind: 'provider-credential' },
        }),
      );
      keep(await client.secrets.submitRequested({ requestId: form.value.requestId, value }));
      return form.value.requestId;
    };

    keep(await client.vault.setup({ method: 'passphrase', passphrase: 'canary pass phrase one' }));
    const list = keep(await client.providers.list({}));
    const anthropic = list.find((p) => p.brand === 'anthropic');
    const openai = list.find((p) => p.brand === 'openai');
    if (!anthropic || !openai) throw new Error('brand rows not seeded');

    // A draft test (onboarding) and the save.
    const draftForm = await formWith(KEY2);
    keep(
      await client.providers.test({
        draft: { brand: 'openai', kind: 'api-key', secretFormId: draftForm },
      }),
    );
    const cred = keep(
      await client.providers.addCredential({
        connectionId: openai.id,
        kind: 'api-key',
        label: 'Work',
        secretFormId: draftForm,
      }),
    ).value;
    const saved = keep(
      await client.providers.addCredential({
        connectionId: anthropic.id,
        kind: 'api-key',
        label: 'Main',
        secretFormId: await formWith(KEY),
      }),
    ).value;
    expect(saved.masked).toBe('sk-ant-…WXYZ');
    keep(await client.providers.test({ credentialId: saved.id }));
    await fail(client.providers.syncModels({ connectionId: anthropic.id }));
    keep(await client.providers.updateCredential({ id: saved.id, label: 'Main key' }));
    keep(await client.providers.models({}));
    keep(await client.providers.refreshUsage({ connectionId: anthropic.id }));
    // A refused save: the form was claimed already.
    await fail(
      client.providers.addCredential({
        connectionId: anthropic.id,
        kind: 'api-key',
        label: 'Again',
        secretFormId: draftForm,
      }),
    );
    const after = keep(await client.providers.list({}));
    expect(after.find((p) => p.id === anthropic.id)?.maskedKey).toBe('sk-ant-…WXYZ');
    keep(await client.providers.removeCredential({ id: cred.id }));

    const db = t.core.db.conn;
    const secretId = db
      .prepare('select secret_id from provider_credentials where id = ?')
      .pluck()
      .get(saved.id) as string;
    expect(secretId).toMatch(/^sec_/);
    expect(
      db.prepare('select owner_kind, owner_id from secrets where id = ?').get(secretId),
    ).toEqual({ owner_kind: 'provider', owner_id: saved.id });

    const tables = (
      db.prepare("select name from sqlite_master where type = 'table'").all() as { name: string }[]
    ).map((r) => r.name);
    const dump = tables
      .map((name) => JSON.stringify(db.prepare(`select * from "${name}"`).all()))
      .join('\n');
    const dataDir = t.dataDir;
    const logs = JSON.stringify(t.sink.records);
    // Closed (checkpointed) but kept: the data dir is scanned byte by byte below.
    t.core.close();

    expect(results.length).toBeGreaterThan(10);
    expect(errors.length).toBeGreaterThan(0);
    for (const [where, text] of [
      ['results', JSON.stringify(results)],
      ['errors', JSON.stringify(errors)],
      ['logs', logs],
      ['tables', dump],
    ] as const) {
      for (const needle of [KEY, KEY2]) expect(text.includes(needle), where).toBe(false);
    }
    for (const file of filesUnder(dataDir)) {
      const bytes = readFileSync(file);
      for (const needle of [KEY, KEY2]) {
        expect(bytes.includes(Buffer.from(needle)), file).toBe(false);
      }
    }
  }, 60_000);
});
