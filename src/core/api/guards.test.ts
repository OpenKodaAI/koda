import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { toKodaError } from '@koda/contracts/errors';
import { resolveMeta } from '@koda/contracts/procedure-meta';
import { contract, meta, type ProcedurePath } from '@koda/contracts/rpc';
import { isAsyncIterator } from './call-helpers';
import { createInProcessClient } from './client';
import { canonicalJson } from '../kernel';
import { createCallInterceptor, type CallInterceptor } from './interceptor';
import { fakeHostBridge, openTestCore, testKeyWrapper } from './testing';

type CallOptions = Parameters<CallInterceptor>[0];
const KEY = '01JF0000000000000000000001';

let t: ReturnType<typeof openTestCore>;
beforeEach(() => {
  t = openTestCore();
});
afterEach(() => t.close());

function procedureAt(path: string): unknown {
  let node: unknown = contract;
  for (const part of path.split('.')) node = (node as Record<string, unknown>)[part];
  return node;
}

/** Calls `path` through the Core's interceptor; `next` stands in for oRPC and the handler. */
function call(
  path: string,
  input: unknown,
  next: () => Promise<unknown> | unknown,
  clientId = 'c1',
) {
  const intercept = createCallInterceptor({
    ...t.core.ports,
    guards: t.core.guards,
    lifecycle: t.core.lifecycle,
  });
  const options = {
    path: path.split('.'),
    procedure: procedureAt(path),
    input,
    context: { principal: 'local-desktop', clientId },
    errors: {},
    signal: undefined,
    lastEventId: undefined,
  } as unknown as CallOptions;
  return intercept({ ...options, next: async () => next() });
}

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return toKodaError(error);
  }
  throw new Error('expected the call to fail');
}

/** Lets queued promise callbacks run. */
async function settle(rounds = 5): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise((resolve) => setImmediate(resolve));
}

function feedRows(): number {
  return t.core.feed.read(0).type === 'items' ? t.core.feed.head() : -1;
}

describe('idempotency (L01 §5.10)', () => {
  it('L01 AC 13: a repeat returns the stored result and changeSeq and writes no second change; another input conflicts and runs nothing', async () => {
    let runs = 0;
    const handler = () => {
      runs += 1;
      const { changeSeq } = t.core.settings.set(`k${runs}`, runs, 'local-desktop');
      return { value: { ok: true }, changeSeq };
    };
    const input = { id: 'agt_01JF0000000000000000000000', idempotencyKey: KEY };
    const first = await call('agents.pause', input, handler);
    const head = feedRows();
    const again = await call('agents.pause', { ...input }, handler);
    expect(again).toEqual(first);
    expect(runs).toBe(1);
    expect(feedRows()).toBe(head);

    const other = { id: 'agt_01JF0000000000000000000009', idempotencyKey: KEY };
    expect((await failure(call('agents.pause', other, handler))).code).toBe('idempotency.conflict');
    expect((await failure(call('agents.resume', input, handler))).code).toBe(
      'idempotency.conflict',
    );
    expect(runs).toBe(1);
    expect(feedRows()).toBe(head);
  });

  it('writes the row in the command transaction: a failure after the commit leaves it pending and a repeat conflicts, never running twice', async () => {
    let runs = 0;
    const input = { id: 'agt_01JF0000000000000000000000', idempotencyKey: KEY };
    const pending = () =>
      t.core.db.conn.prepare('select result from idempotency_keys where key = ?').pluck().get(KEY);
    const committedThenFailed = () => {
      runs += 1;
      t.core.settings.set('k', runs, 'local-desktop');
      // The row was written in that transaction, before the handler returned.
      expect(pending()).toBe(JSON.stringify({ $koda: 'pending' }));
      throw new Error('boom after commit');
    };
    await failure(call('agents.pause', input, committedThenFailed));
    expect(pending()).toBe(JSON.stringify({ $koda: 'pending' }));
    const repeat = await failure(call('agents.pause', input, committedThenFailed));
    expect(repeat.code).toBe('idempotency.conflict');
    expect(runs).toBe(1);
  });

  it('a write rolled back by the command leaves no row (the hook runs only before a commit)', async () => {
    const input = { id: 'agt_01JF0000000000000000000000', idempotencyKey: KEY };
    await failure(
      call('agents.pause', input, () =>
        t.core.db.write(() => {
          throw new Error('rolled back');
        }),
      ),
    );
    expect(t.core.db.conn.prepare('select count(*) from idempotency_keys').pluck().get()).toBe(0);
  });

  it('onboarding.createTeam owns its key: the store is not used (L10 §5.10)', async () => {
    let runs = 0;
    const input = { starters: [{ id: 'lead', name: 'Nova', role: 'Lead' }], idempotencyKey: KEY };
    const handler = () => {
      runs += 1;
      return { value: [], changeSeq: 0 };
    };
    await call('onboarding.createTeam', input, handler);
    await call('onboarding.createTeam', { ...input, starters: [] }, handler);
    expect(runs).toBe(2);
    expect(t.core.db.conn.prepare('select count(*) from idempotency_keys').pluck().get()).toBe(0);
  });

  it('runs a command whose first attempt failed again, and waits for a call in flight', async () => {
    let runs = 0;
    const input = { id: 'agt_01JF0000000000000000000000', idempotencyKey: KEY };
    await failure(
      call('agents.pause', input, () => {
        runs += 1;
        throw new Error('boom');
      }),
    );
    let release: (v: unknown) => void = () => undefined;
    const gate = new Promise((resolve) => (release = resolve));
    const slow = call('agents.pause', input, () => {
      runs += 1;
      return gate;
    });
    const repeat = call('agents.pause', input, () => {
      runs += 1;
      return { value: { ok: true }, changeSeq: 99 };
    });
    await Promise.resolve();
    release({ value: { ok: true }, changeSeq: 7 });
    expect(await slow).toEqual({ value: { ok: true }, changeSeq: 7 });
    expect(await repeat).toEqual({ value: { ok: true }, changeSeq: 7 });
    expect(runs).toBe(2);
  });

  it('a keyed command that hits its deadline keeps the key until its handler settles: a late commit is never run twice', async () => {
    let runs = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const input = { id: 'agt_01JF0000000000000000000000', idempotencyKey: KEY };
    const late = async () => {
      runs += 1;
      await gate;
      const { changeSeq } = t.core.settings.set('k', runs, 'local-desktop');
      return { value: { ok: true }, changeSeq };
    };
    const first = failure(call('agents.pause', input, late));
    await settle();
    t.clock.advance(60_000);
    expect((await first).code).toBe('rpc.timeout');
    // The client retries with the same key while the orphaned handler still runs.
    const repeat = call('agents.pause', { ...input }, late);
    await settle();
    expect(runs).toBe(1);
    release();
    expect(await repeat).toEqual({ value: { ok: true }, changeSeq: t.core.feed.head() });
    expect(runs).toBe(1);
  });

  it('a timed-out keyed command whose handler commits and then fails leaves the key pending: a repeat conflicts', async () => {
    let runs = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const input = { id: 'agt_01JF0000000000000000000000', idempotencyKey: KEY };
    const late = async () => {
      runs += 1;
      await gate;
      t.core.settings.set('k', runs, 'local-desktop');
      throw new Error('failed after its commit');
    };
    const first = failure(call('agents.pause', input, late));
    await settle();
    t.clock.advance(60_000);
    expect((await first).code).toBe('rpc.timeout');
    release();
    await settle();
    const repeat = await failure(call('agents.pause', input, late));
    expect(repeat.code).toBe('idempotency.conflict');
    expect(runs).toBe(1);
  });

  it('matches a row of an earlier boot on key, principal and procedure alone (R92)', async () => {
    const input = { id: 'agt_01JF0000000000000000000000', idempotencyKey: KEY };
    await call('agents.pause', input, () => ({ value: { ok: true }, changeSeq: 3 }));
    const first = t;
    first.core.close();
    t = openTestCore({}, first.dataDir, { clockStart: first.clock.now() + 60_000 });
    // The new boot has a new HMAC key: the input hash cannot be compared, the stored result returns.
    const result = await call('agents.pause', input, () => ({ value: { ok: true }, changeSeq: 4 }));
    expect(result).toEqual({ value: { ok: true }, changeSeq: 3 });
    expect(
      (await failure(call('agents.resume', input, () => ({ value: { ok: true }, changeSeq: 5 }))))
        .code,
    ).toBe('idempotency.conflict');
    t.core.close();
    t = first; // its close() removes the temp dir
  });

  it('expires keys after 24 h', async () => {
    const input = { id: 'agt_01JF0000000000000000000000', idempotencyKey: KEY };
    await call('agents.pause', input, () => ({ value: { ok: true }, changeSeq: 1 }));
    t.clock.advance(24 * 60 * 60 * 1_000 + 1);
    const result = await call('agents.resume', input, () => ({
      value: { ok: true },
      changeSeq: 2,
    }));
    expect(result).toEqual({ value: { ok: true }, changeSeq: 2 });
  });
});

describe('sensitive procedures are never stored (L01 §5.10, R92)', () => {
  const SENSITIVE = Object.keys(meta).filter(
    (path) => resolveMeta(meta[path as ProcedurePath]).sensitive,
  );
  const CANARY = 'canary-correct-horse-battery-staple-1234567890';
  const FIXTURES: Record<string, Record<string, unknown>> = {
    'secrets.reveal': { secretId: 'sec_01JF0000000000000000000000' },
    'code.getRepo': { repoId: 'rep_01JF0000000000000000000000' },
    'code.attachTerminal': { id: 'trm_01JF0000000000000000000000' },
    'code.jobLog': { repoId: 'rep_01JF0000000000000000000000', jobId: 'job-1' },
    'code.explanation': { explanationId: 'pxp_01JF0000000000000000000000' },
    'mcp.authFlow': { flowId: 'auth-selector-1' },
    'integrations.connectFlow': { flowId: 'connect-selector-1' },
    'computer.live': { computerSessionId: 'cus_01JF0000000000000000000000' },
    'computer.takeover.view': { computerSessionId: 'cus_01JF0000000000000000000000' },
    'remote.pairing.result': { pairingId: 'pai_01JF0000000000000000000000' },
    'vault.setup': { passphrase: CANARY },
    'vault.unlock': { passphrase: CANARY },
    'vault.setRecoveryPassphrase': { passphrase: CANARY },
    'secrets.submitRequested': { formId: 'sfm_01JF0000000000000000000000', value: CANARY },
  };

  it('L01 AC 32: every sensitive procedure skips the store and runs again on repeat (stand-in handlers)', async () => {
    for (const path of Object.keys(FIXTURES)) expect(SENSITIVE).toContain(path);
    for (const path of SENSITIVE) {
      const { kind } = resolveMeta(meta[path as ProcedurePath]);
      const fields = FIXTURES[path] ?? {};
      const input = kind === 'command' ? { ...fields, idempotencyKey: KEY } : fields;
      const result = { value: { value: CANARY }, changeSeq: 0 };
      let runs = 0;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const reply = await call(path, input, () => {
          runs += 1;
          return kind === 'stream'
            ? (async function* () {
                yield result;
              })()
            : result;
        });
        if (kind === 'stream') {
          if (!isAsyncIterator(reply)) throw new Error(path + ' did not open a stream');
          expect((await reply.next()).value).toEqual(result);
          expect((await reply.next()).done).toBe(true);
        }
      }
      expect(runs, path).toBe(2);
    }

    const db = new Database(join(t.dataDir, 'koda.db'), { readonly: true });
    try {
      expect(db.prepare('select count(*) from idempotency_keys').pluck().get()).toBe(0);
      const needles = [CANARY];
      for (const path of Object.keys(FIXTURES)) {
        const input = FIXTURES[path] ?? {};
        needles.push(createHash('sha256').update(canonicalJson(input)).digest('hex'));
      }
      const tables = db
        .prepare("select name from sqlite_master where type = 'table'")
        .pluck()
        .all() as string[];
      for (const table of tables) {
        const dump = JSON.stringify(db.prepare(`select * from "${table}"`).all());
        for (const needle of needles) expect(dump).not.toContain(needle);
      }
    } finally {
      db.close();
    }
  });
});

describe('sensitive procedures through their real handlers (L01 §5.10, AC 32)', () => {
  const PASS = 'ac32-canary-passphrase-one';
  const RECOVERY = 'ac32-canary-recovery-passphrase';
  const API_KEY = 'ac32-canary-api-key-0123456789';
  const FORM_VALUE = 'ac32-canary-form-value-9876543210';

  /** Every cell as text, BLOBs decoded, so a value stored as bytes is seen too. */
  function dumpTables(db: Database.Database): string {
    const tables = db
      .prepare("select name from sqlite_master where type = 'table'")
      .pluck()
      .all() as string[];
    return tables
      .map((table) =>
        JSON.stringify(db.prepare(`select * from "${table}"`).all(), (_key, value: unknown) =>
          Buffer.isBuffer(value) ? value.toString('utf8') : value,
        ),
      )
      .join('\n');
  }

  it('L01 AC 32: the five sensitive commands, called with a key, leave no row, value or input hash in koda.db or a backup', async () => {
    t.close();
    t = openTestCore({}, undefined, {
      ports: {
        keyWrapper: testKeyWrapper(),
        hostBridge: fakeHostBridge({
          'os.confirm': () => ({ confirmed: true }),
          'os.clipboardWriteSecret': () => ({ ok: true }),
        }),
      },
    });
    const client = createInProcessClient(t.core);
    const inputs: unknown[] = [];
    const sent = <I>(input: I): I => {
      inputs.push(input);
      return input;
    };
    await client.vault.setup(
      sent({ method: 'passphrase' as const, passphrase: PASS, idempotencyKey: KEY }),
    );
    await client.vault.setRecoveryPassphrase(sent({ passphrase: RECOVERY, idempotencyKey: KEY }));
    await client.vault.unlock(sent({ passphrase: PASS, idempotencyKey: KEY }));
    await client.vault.unlock(sent({ passphrase: PASS, idempotencyKey: KEY }));
    const created = await client.secrets.set({ kind: 'api-key', label: 'AC 32', value: API_KEY });
    const id = created.value.ref.slice('secret://'.length) as `sec_${string}`;
    const revealed = await client.secrets.reveal(sent({ id, idempotencyKey: KEY }));
    expect(revealed.value.value).toBe(API_KEY);
    const form = await client.secrets.createForm({
      purposeKey: 'providers.add.title',
      fields: [
        { name: 'key', label: 'Key', kind: 'secret', required: true, secretKind: 'api-key' },
      ],
      target: { kind: 'provider-credential' },
    });
    await client.secrets.submitRequested(
      sent({ requestId: form.value.requestId, value: FORM_VALUE, idempotencyKey: KEY }),
    );

    const db = t.core.db.conn;
    expect(db.prepare('select count(*) from idempotency_keys').pluck().get()).toBe(0);
    db.pragma('wal_checkpoint(TRUNCATE)');
    const backup = join(t.dataDir, 'ac32-backup.db');
    await db.backup(backup);
    const needles = [PASS, RECOVERY, API_KEY, FORM_VALUE];
    for (const input of inputs) {
      needles.push(createHash('sha256').update(canonicalJson(input)).digest('hex'));
      needles.push(createHash('sha256').update(JSON.stringify(input)).digest('hex'));
    }
    const copy = new Database(backup, { readonly: true });
    try {
      for (const text of [dumpTables(db), dumpTables(copy)]) {
        for (const needle of needles) expect(text).not.toContain(needle);
      }
    } finally {
      copy.close();
    }
    for (const file of [join(t.dataDir, 'koda.db'), backup]) {
      const bytes = readFileSync(file);
      for (const needle of needles) expect(bytes.includes(Buffer.from(needle))).toBe(false);
    }
  });
});

describe('rate limit and size (L01 §5.10)', () => {
  it('L01 AC 34: 401 calls in one burst from local-desktop get rpc.rate_limited with retryAfterMs', async () => {
    const client = createInProcessClient(t.core);
    for (let i = 0; i < 400; i++) await client.system.ping({});
    const error = await failure(client.system.ping({}));
    expect(error.code).toBe('rpc.rate_limited');
    expect(error.retryable).toBe(true);
    expect(error.messageRef.params?.['retryAfterMs']).toBeGreaterThan(0);
    t.clock.advance(5);
    await expect(client.system.ping({})).resolves.toMatchObject({ ok: true });
    // Another client has its own bucket.
    await expect(
      createInProcessClient(t.core, 'local-desktop', 'c2').system.ping({}),
    ).resolves.toMatchObject({ ok: true });
  });

  it('L01 AC 34: a 17 MiB message fails rpc.payload_too_large', async () => {
    const client = createInProcessClient(t.core);
    const nonce = 'x'.repeat(17 * 1024 * 1024);
    expect((await failure(client.system.ping({ nonce }))).code).toBe('rpc.payload_too_large');
  });
});

describe('draining gate (L01 §4.2)', () => {
  it('refuses commands with core.shutting_down while draining, except allowedWhileDraining ones', async () => {
    t.core.lifecycle.ready();
    t.core.lifecycle.drain();
    const handler = () => ({ value: { ok: true }, changeSeq: 0 });
    const error = await failure(
      call('agents.pause', { id: 'agt_01JF0000000000000000000000' }, handler),
    );
    expect(error).toMatchObject({ code: 'core.shutting_down', retryable: true });
    await expect(
      call('streams.cancel', { streamId: 'stream-0001' }, handler),
    ).resolves.toMatchObject({ value: { ok: true } });
    await expect(call('system.health', {}, () => ({ state: 'draining' }))).resolves.toBeTruthy();
  });
});

describe('input validation (L01 §5.10)', () => {
  it('L01 AC 12: an unknown key is rpc.invalid_input; the log line names the issue path and holds no value', async () => {
    const client = createInProcessClient(t.core);
    const value = 'value-that-must-not-be-logged';
    const error = await failure(
      client.system.hello({
        contractVersion: '0.2.0',
        client: { kind: 'desktop', version: '1' },
        sneaky: value,
      } as never),
    );
    expect(error.code).toBe('rpc.invalid_input');
    expect(error.detail).toContain('sneaky');
    const lines = t.sink.records.filter((r) => r.msg === 'rpc call');
    expect(lines.at(-1)).toMatchObject({ procedure: 'system.hello', code: 'rpc.invalid_input' });
    expect(JSON.stringify(t.sink.records)).not.toContain(value);
    expect(JSON.stringify(error.toJSON())).not.toContain(value);
  });

  it('caps client-chosen key names: each path segment at 64 characters, at most 20 paths', async () => {
    const client = createInProcessClient(t.core);
    const long = `k${'x'.repeat(200)}`;
    const extra = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`${long}${i}`, 1]));
    const error = await failure(
      client.system.hello({
        contractVersion: '0.2.0',
        client: { kind: 'desktop', version: '1' },
        ...extra,
      } as never),
    );
    expect(error.code).toBe('rpc.invalid_input');
    expect(error.detail).not.toContain('x'.repeat(64));
    expect(error.detail).toContain('(+10 more)');
    const logged = t.sink.records.filter((r) => r.msg === 'rpc call').at(-1);
    expect(String(logged?.['issues']).length).toBeLessThan(20 * 70 + 40);
  });

  it('a sensitive procedure reports only the number of issues, never a key name', async () => {
    const client = createInProcessClient(t.core);
    const pasted = 'sk-pasted-into-a-key-name-0123456789';
    const error = await failure(client.vault.unlock({ passphrase: 'p', [pasted]: true } as never));
    expect(error).toMatchObject({ code: 'rpc.invalid_input', detail: 'invalid: 1 issue(s)' });
    expect(JSON.stringify(error.toJSON())).not.toContain('pasted');
    expect(JSON.stringify(t.sink.records)).not.toContain('pasted');
  });
});
