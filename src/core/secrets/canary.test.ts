import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import type { KodaClient } from '@koda/contracts/rpc';
import { openDb } from '../db';
import {
  createInProcessClient,
  fakeHostBridge,
  openTestCore,
  testKeyWrapper,
} from '../api/testing';
import { migratedTestDb } from '../db/testing';
import { secretsHarness } from './test-harness';

/**
 * The canary (L03 AC 8, 21, 46): fixture secrets go through every M1 procedure of the module over
 * the real router; then no log line, event, change-feed row, error or RPC result (other than the
 * catalogued reveal path), and no byte of the database, its WAL or a backup, holds a value or the
 * SHA-256 of a sensitive call's input. No sensitive call leaves an `idempotency_keys` row.
 */

const PASS = 'canary passphrase number one';
const PASS2 = 'canary passphrase number two';
const RECOVERY = 'canary recovery passphrase';
const API_KEY = 'sk-ant-api03-CANARYKEY-0123456789abcdefghij';
const API_KEY2 = 'canary-second-api-key-value-zz';
const FORM_VALUE = 'canary-form-value-0987654321';
const LOGIN_PASSWORD = 'canary-login-password-777';
const LOGIN = JSON.stringify({ username: 'ada', password: LOGIN_PASSWORD });
const TOO_LARGE = `canary-too-large-${'z'.repeat(65_536)}`;
const WEAK = 'canary-weak';

const VALUES = [PASS, PASS2, RECOVERY, API_KEY, API_KEY2, FORM_VALUE, LOGIN_PASSWORD, WEAK];

const ULID_A = '01JF0000000000000000000001';
const ULID_B = '01JF0000000000000000000002';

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

/**
 * The real client: every call passes the API interceptor (principal, idempotency store, sensitive
 * error stripping, the call log) as it does over a MessagePort.
 */
function clientOf(core: ReturnType<typeof openTestCore>['core']): KodaClient {
  return createInProcessClient(core);
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

describe('secrets canary (L03 §3, §5.6)', () => {
  it('L03 AC 46: sensitive procedures leave no idempotency row and no value or input hash anywhere', async () => {
    const bridge = fakeHostBridge({
      'os.confirm': () => ({ confirmed: true }),
      'os.clipboardWriteSecret': () => ({ ok: true }),
    });
    t = openTestCore({}, undefined, {
      ports: { hostBridge: bridge, keyWrapper: testKeyWrapper() },
    });
    const client = clientOf(t.core);
    const results: unknown[] = [];
    const errors: unknown[] = [];
    const inputs: unknown[] = [];
    const keep = <T>(value: T): T => {
      results.push(value);
      return value;
    };
    const fail = async (call: Promise<unknown>) => {
      try {
        keep(await call);
      } catch (error) {
        errors.push(toKodaError(error).toJSON(), String(error), (error as Error).stack);
      }
    };
    const sensitive = <I>(input: I): I => {
      inputs.push(input);
      return input;
    };

    keep(await client.vault.status({}));
    const setup = sensitive({
      method: 'passphrase' as const,
      passphrase: PASS,
      idempotencyKey: ULID_A,
    });
    keep(await client.vault.setup(setup));
    keep(await client.vault.setup(setup)); // a repeat runs again, never replayed
    await fail(client.vault.setup({ method: 'passphrase', passphrase: WEAK } as never));
    keep(
      await client.vault.setRecoveryPassphrase(
        sensitive({ passphrase: RECOVERY, idempotencyKey: ULID_A }),
      ),
    );
    keep(await client.vault.unlock(sensitive({ passphrase: PASS, idempotencyKey: ULID_A })));

    const set = sensitive({
      kind: 'api-key' as const,
      label: 'Canary key',
      value: API_KEY,
      idempotencyKey: ULID_B,
    });
    const first = keep(await client.secrets.set(set));
    keep(await client.secrets.set(set)); // executed again: a second secret
    const id = first.value.ref.slice('secret://'.length) as `sec_${string}`;
    const update = sensitive({
      id,
      kind: 'api-key' as const,
      label: 'Canary key',
      value: API_KEY2,
      expectedRev: 1,
      idempotencyKey: ULID_A,
    });
    keep(await client.secrets.set(update));
    await fail(client.secrets.set(update)); // refused by its own rule: db.conflict
    await fail(client.secrets.set({ kind: 'env', label: 'big', value: TOO_LARGE }));
    keep(
      await client.secrets.set(
        sensitive({
          kind: 'login' as const,
          label: 'Bank',
          value: LOGIN,
          allowedOrigins: ['https://bank.example'],
        }),
      ),
    );

    const revealed = await client.secrets.reveal(sensitive({ id, idempotencyKey: ULID_A }));
    expect(revealed.value.value).toBe(API_KEY2); // the catalogued reveal path
    keep(await client.secrets.copy(sensitive({ id, idempotencyKey: ULID_A })));

    const form = keep(
      await client.secrets.createForm({
        purposeKey: 'providers.add.title',
        fields: [
          { name: 'key', label: 'Key', kind: 'secret', required: true, secretKind: 'api-key' },
        ],
        target: { kind: 'provider-credential' },
      }),
    );
    const submit = sensitive({
      requestId: form.value.requestId,
      value: FORM_VALUE,
      idempotencyKey: ULID_B,
    });
    keep(await client.secrets.submitRequested(submit));
    await fail(client.secrets.submitRequested(submit)); // secure_form.answered, not replayed

    keep(
      await client.vault.rekey(
        sensitive({ passphrase: PASS, recoveryPassphrase: RECOVERY, idempotencyKey: ULID_A }),
      ),
    );
    keep(await client.vault.setup(sensitive({ method: 'passphrase' as const, passphrase: PASS2 })));
    keep(await client.secrets.list({}));
    keep(await client.audit.list({}));
    keep(await client.vault.status({}));

    // A restart, a wrong passphrase and an unlock.
    t.core.close();
    const dataDir = t.dataDir;
    const again = openTestCore({}, dataDir, {
      ports: { hostBridge: bridge, keyWrapper: testKeyWrapper() },
      clockStart: t.clock.now() + 60_000,
    });
    const client2 = clientOf(again.core);
    await fail(client2.vault.unlock({ passphrase: PASS }));
    keep(await client2.vault.unlock(sensitive({ passphrase: PASS2 })));
    keep(await client2.secrets.list({}));
    const liveFiles = filesUnder(dataDir).map((file) => [file, readFileSync(file)] as const);
    again.core.close();

    // A backup of the closed database, read with the module's own connection type.
    const backupFile = join(dataDir, 'canary-backup.db');
    const raw = openDb(join(dataDir, 'koda.db'), { clock: again.clock, logger: again.logger });
    await raw.conn.backup(backupFile);
    const idempotencyRows = raw.conn.prepare('select count(*) as n from idempotency_keys').get();
    const tableDump = (
      raw.conn.prepare("select name from sqlite_master where type = 'table'").all() as {
        name: string;
      }[]
    )
      .map((r) => JSON.stringify(raw.conn.prepare(`select * from "${r.name}"`).all()))
      .join('\n');
    raw.close();
    expect(idempotencyRows).toEqual({ n: 0 });

    // The scan sees what it should: every call left a result or an error, the logs are not empty.
    expect(results.length).toBeGreaterThanOrEqual(18);
    // weak passphrase, db.conflict, too large, secure_form.answered, wrong passphrase
    expect(errors.length).toBe(5 * 3);
    expect(t.sink.records.length).toBeGreaterThan(0);
    const hashes = inputs.map((input) => sha256(JSON.stringify(input)));
    const needles = [...VALUES, ...hashes];
    const texts: [string, string][] = [
      ['tables', tableDump],
      ['logs', JSON.stringify([...t.sink.records, ...again.sink.records])],
      ['results', JSON.stringify(results)],
      ['errors', JSON.stringify(errors)],
    ];
    for (const [where, text] of texts) {
      for (const needle of needles)
        expect(text.includes(needle), `${where} holds a value`).toBe(false);
    }
    const files = [...liveFiles, ...filesUnder(dataDir).map((f) => [f, readFileSync(f)] as const)];
    expect(files.some(([file]) => file.endsWith('-wal'))).toBe(true);
    expect(files.some(([file]) => file === backupFile)).toBe(true);
    for (const [file, bytes] of files) {
      for (const needle of needles) {
        expect(bytes.includes(Buffer.from(needle)), `${file} holds a value`).toBe(false);
      }
    }
  }, 60_000);
});

describe('canary over the database (L03 AC 21, 46)', () => {
  it('L03 AC 46: events, change feed and idempotency_keys after the sensitive calls', async () => {
    const bridge = fakeHostBridge({
      'os.confirm': () => ({ confirmed: true }),
      'os.clipboardWriteSecret': () => ({ ok: true }),
    });
    const m = migratedTestDb();
    const s = secretsHarness(m, { bridge, keyWrapper: testKeyWrapper() });
    try {
      await s.api.vaultSetup(
        { method: 'passphrase', passphrase: PASS, idempotencyKey: ULID_A },
        'local-desktop',
      );
      const out = await s.api.setSecret(
        { kind: 'api-key', label: 'Canary', value: API_KEY, idempotencyKey: ULID_A },
        'local-desktop',
      );
      const id = out.value.ref.slice(9) as `sec_${string}`;
      await s.api.revealSecret({ id, idempotencyKey: ULID_A }, 'local-desktop');
      await s.api.copySecret({ id }, 'local-desktop');
      m.db.conn.pragma('wal_checkpoint(PASSIVE)');
      await m.db.conn.backup(join(m.dir, 'canary.bak'));
      const tables = (
        m.db.conn.prepare("select name from sqlite_master where type = 'table'").all() as {
          name: string;
        }[]
      ).map((r) => r.name);
      const dump = tables
        .map((name) => JSON.stringify(m.db.conn.prepare(`select * from "${name}"`).all()))
        .join('\n');
      for (const value of [PASS, API_KEY]) expect(dump).not.toContain(value);
      expect(m.db.conn.prepare('select count(*) as n from idempotency_keys').get()).toEqual({
        n: 0,
      });
      for (const file of filesUnder(m.dir)) {
        expect(readFileSync(file).includes(Buffer.from(API_KEY))).toBe(false);
      }
      expect(JSON.stringify(m.sink.records)).not.toContain(API_KEY);
    } finally {
      s.close();
      m.close();
    }
  });

  it('L03 AC 21: after a restart and unlock, a value printed before any use of it is redacted', async () => {
    const m = migratedTestDb();
    let s = secretsHarness(m);
    try {
      await s.api.vaultSetup({ method: 'passphrase', passphrase: PASS }, 'local-desktop');
      await s.api.setSecret(
        { kind: 'env', label: 'Deploy token', value: API_KEY },
        'local-desktop',
      );
      s.close();
      s = secretsHarness(m);
      await s.vault.ready();
      expect(s.redactor.redact(`token=${API_KEY}`).text).not.toContain('[secret:');
      await s.api.vaultUnlock({ passphrase: PASS }, 'local-desktop');
      expect(s.redactor.redact(`token=${API_KEY}`).text).toBe('token=[secret:Deploy token]');
    } finally {
      s.close();
      m.close();
    }
  });
});
