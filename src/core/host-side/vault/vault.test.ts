import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createKernelMeta } from '../../db';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import { tempDir } from '../../kernel/testing';
import { createHostVault, posixGuard, windowsGuard } from './index';
import type { VaultPut, VaultStep, VaultUse } from './ports';

const NS = '01J0000000000000000000HOST';
const A = 'provider:cred_a';
const B = 'provider:cred_b';
const X = 'aut_00000000000000000000000001';
const Y = 'aut_00000000000000000000000002';
const windows = process.platform === 'win32';

let h: MigratedTestDb;
let dir: ReturnType<typeof tempDir>;
let uses: VaultUse[];
let primed: string[];
beforeEach(() => {
  h = migratedTestDb();
  dir = tempDir();
  uses = [];
  primed = [];
});
afterEach(() => {
  h.close();
  dir.cleanup();
});

const guard = () =>
  windows
    ? windowsGuard(process.env['SystemRoot'] ?? 'C:\\Windows')
    : posixGuard(process.getuid?.());
/** A new Core over the same files and the same database. */
const vault = (patch: { namespace?: string; crash?: VaultStep; folder?: string } = {}) =>
  createHostVault({
    ...{ db: h.db, clock: h.clock, logger: h.logger, random: randomBytes, guard: guard() },
    ...{ meta: createKernelMeta(h), namespace: patch.namespace ?? NS },
    folder: patch.folder ?? dir.path,
    redactor: {
      prime: (_scope, values) => void (primed = [...values]),
      release: () => (primed = []),
    },
    used: (_tx, use) => void uses.push(use),
    fault(step) {
      if (step === patch.crash) throw new Error(`stopped at ${step}`);
    },
  });
const put = (ref: string, value: string, more: Partial<VaultPut> = {}): VaultPut => ({
  ...{ ref, kind: 'provider', value, scope: [X] },
  ...more,
});
const file = (name = 'vault.key') => join(dir.path, name);
const read = (v: ReturnType<typeof vault>, automationId = X, refs = [A, B]) =>
  v.use({ runId: 'run_1', automationId, refs }).values.map(({ value }) => value);
const oauth = {
  ...{ grantId: 'ihg_1', tokenUrl: 'https://as.test/token', accessExpiresAt: null },
  client: { id: 'koda', secret: 'client-secret-canary' },
};

describe('the key file of the host vault', () => {
  it('L03 AC 31: the first use makes a key that only this user can read', () => {
    const v = vault();
    expect([v.state(), existsSync(file())]).toEqual(['none', false]);
    expect(v.enable({ rotate: false })).toBe('created');
    expect(v.enable({ rotate: false })).toBe('present');
    const bytes = readFileSync(file());
    expect([bytes.length, bytes.subarray(0, 8).toString()]).toEqual([56, 'koda-hv1']);
    if (!windows) expect(statSync(file()).mode & 0o777).toBe(0o600);
    expect(v.state()).toBe('ok');
  });

  it.skipIf(windows).each([
    ['readable by the group', () => chmodSync(file(), 0o640)],
    ['readable by everybody', () => chmodSync(file(), 0o644)],
    [
      'a link to a good key',
      () => {
        renameSync(file(), file('elsewhere'));
        symlinkSync(file('elsewhere'), file());
      },
    ],
    ['known by a second name', () => linkSync(file(), file('second'))],
    ['cut short', () => writeFileSync(file(), readFileSync(file()).subarray(0, 40))],
    [
      'a folder',
      () => {
        rmSync(file());
        symlinkSync(dir.path, file());
      },
    ],
  ])('L03 AC 31: a key file that is %s locks the vault and nothing is stored', (_name, change) => {
    const first = vault();
    first.enable({ rotate: false });
    first.put(put(A, 'value-a-canary'));
    change();
    // The running Core and the next one see the same.
    for (const v of [first, vault()]) {
      expect(read(v)).toEqual([]);
      expect(v.state()).toBe('key_file_insecure');
      expect(() => v.put(put(B, 'value-b-canary'))).toThrow(
        expect.objectContaining({ code: 'vault.key_file_insecure' }) as Error,
      );
      // What the desktop sends at each new link is no wish for a new key.
      expect(v.enable({ rotate: false })).toBe('present');
      expect(v.state()).toBe('key_file_insecure');
    }
    expect(h.db.conn.prepare('select count(*) from host_vault').pluck().get()).toBe(1);
  });

  it.skipIf(windows)(
    'L03 AC 31: a key that others could read stays out after its rights are back',
    () => {
      const v = vault();
      v.enable({ rotate: false });
      v.put(put(A, 'value-a-canary'));
      const before = readFileSync(file());
      chmodSync(file(), 0o644);
      expect(v.state()).toBe('key_file_insecure');
      chmodSync(file(), 0o600);
      expect([v.state(), vault().state(), read(vault())]).toEqual([
        ...['key_file_insecure', 'key_file_insecure', []],
      ]);
      expect(v.enable({ rotate: true })).toBe('created');
      expect([v.state(), read(v), readFileSync(file()).equals(before)]).toEqual(['ok', [], false]);
      v.put(put(A, 'value-a-canary'));
      expect(read(v)).toEqual(['value-a-canary']);
    },
  );

  it.runIf(windows)('L03 AC 31: on Windows the access list decides', async () => {
    const { execFileSync } = await import('node:child_process');
    const v = vault();
    v.enable({ rotate: false });
    v.put(put(A, 'value-a-canary'));
    expect([v.state(), vault().state()]).toEqual(['ok', 'ok']);
    execFileSync('icacls.exe', [file(), '/grant', '*S-1-5-32-545:R', '/Q']);
    expect([vault().state(), read(vault())]).toEqual(['key_file_insecure', []]);
  });
});

describe('the entries of the host vault', () => {
  it('L03 AC 31: a row that was copied to another ref, kind or namespace does not open', () => {
    const v = vault();
    v.enable({ rotate: false });
    v.put(put(A, 'value-a-canary'));
    const copy = (ref: string, kind: string) =>
      h.db.conn
        .prepare(
          `insert into host_vault select ?, ?, key_id, nonce, ciphertext, scope_json, expires_at,
             updated_at from host_vault where ref = ?`,
        )
        .run(ref, kind, A);
    copy(B, 'provider');
    copy('provider:cred_c', 'env');
    expect(read(v, X, [A, B, 'provider:cred_c'])).toEqual(['value-a-canary']);
    // The next Core throws them away and says so.
    const next = vault();
    expect([next.state(), next.list().map(({ ref }) => ref)]).toEqual(['host_key_mismatch', [A]]);

    const other = tempDir();
    copyFileSync(file(), join(other.path, 'vault.key'));
    chmodSync(join(other.path, 'vault.key'), 0o600);
    if (!windows) expect(read(vault({ namespace: 'other', folder: other.path }))).toEqual([]);
    other.cleanup();
  });

  it('L03 AC 31: a run gets the entries of its automation, and each opening is written down', () => {
    const v = vault();
    v.enable({ rotate: false });
    v.put(put(A, 'value-a-canary', { scope: [X] }));
    v.put(put(B, 'value-b-canary', { scope: [Y] }));
    expect([read(v, X), read(v, Y), read(v, 'aut_other')]).toEqual([
      ...[['value-a-canary'], ['value-b-canary'], []],
    ]);
    expect(uses).toEqual([
      { runId: 'run_1', automationId: X, refs: [A] },
      { runId: 'run_1', automationId: Y, refs: [B] },
    ]);
    expect(primed).toEqual(['value-a-canary', 'value-b-canary']);
    v.put(put(A, 'value-a-canary', { scope: [X], expiresAt: h.clock.now() + 10 }));
    h.clock.advance(10);
    expect(read(v, X)).toEqual([]);
  });

  it('L03 AC 31: turning it off removes the rows and the file', () => {
    const v = vault();
    v.enable({ rotate: false });
    v.put(put(A, 'value-a-canary'));
    v.wipe();
    expect([v.state(), v.list(), existsSync(file()), primed]).toEqual(['none', [], false, []]);
    expect(vault().state()).toBe('none');
    v.enable({ rotate: false });
    v.wipe('orphan_deleted');
    expect([v.state(), vault().state()]).toEqual(['orphan_deleted', 'orphan_deleted']);
  });

  it('L24b §5.33.3: the host keeps its own keys where no desktop can name them', () => {
    const v = vault();
    v.enable({ rotate: false });
    v.own.set('room', 'room-key-canary');
    expect([v.own.get('room'), vault().own.get('room'), v.list()]).toEqual([
      ...['room-key-canary', 'room-key-canary', []],
    ]);
    expect(read(v, X, ['#room'])).toEqual([]);
    v.enable({ rotate: true });
    expect(v.own.get('room')).toBe('room-key-canary');
  });

  it('L24b §5.33.3: a grant keeps the token that this host renewed, and lends no refresh token', () => {
    const v = vault();
    v.enable({ rotate: false });
    const grant = put(A, 'refresh-1-canary', { kind: 'integration', oauth });
    v.put(grant);
    expect(v.use({ runId: 'run_1', automationId: X, refs: [A] })).toEqual({
      values: [],
      stale: [A],
    });
    expect(v.grant(A)).toMatchObject({ refreshToken: 'refresh-1-canary', client: oauth.client });
    v.refreshed(A, {
      ...{ accessToken: 'access-1-canary', refreshToken: 'refresh-2-canary' },
      expiresAt: h.clock.now() + 3_600_000,
    });
    // The desktop did not hear the answer and sends its first copy again.
    v.put({ ...grant, scope: [X, Y] });
    expect(read(v, Y, [A])).toEqual(['access-1-canary']);
    expect(vault().grant(A)?.refreshToken).toBe('refresh-2-canary');
    expect(primed).toContain('client-secret-canary');
    const dump = JSON.stringify(h.db.conn.prepare('select * from host_oauth_grants').all());
    expect(dump).not.toContain('canary');
    v.put({ ...grant, value: 'refresh-9-canary', oauth: { ...oauth, grantId: 'ihg_2' } });
    expect(v.grant(A)).toMatchObject({ grantId: 'ihg_2', refreshToken: 'refresh-9-canary' });
  });
});

describe('a new key for the host vault', () => {
  it.each(['rotate.written', 'rotate.encrypted', 'rotate.renamed'] as const)(
    'L03 AC 40: a Core that stops at %s starts again with every entry readable',
    (crash) => {
      vault().enable({ rotate: false });
      const v = vault({ crash });
      v.put(put(A, 'value-a-canary'));
      v.put(put(B, 'value-b-canary'));
      const before = readFileSync(file());
      expect(() => v.enable({ rotate: true })).toThrow(crash);
      const next = vault();
      expect([next.state(), read(next)]).toEqual(['ok', ['value-a-canary', 'value-b-canary']]);
      expect(existsSync(file('vault.key.next'))).toBe(false);
      expect(readFileSync(file()).equals(before)).toBe(crash === 'rotate.written');
      expect(next.enable({ rotate: true })).toBe('rotated');
      expect(read(vault())).toEqual(['value-a-canary', 'value-b-canary']);
    },
  );

  it('L03 AC 40: an entry whose key is gone is thrown away and told until the desktop wrote it down', () => {
    const v = vault();
    v.enable({ rotate: false });
    v.put(put(A, 'value-a-canary'));
    v.put(put(B, 'refresh-canary', { kind: 'integration', oauth }));
    rmSync(file());
    const next = vault();
    expect([next.state(), read(next), next.grant(B)]).toEqual(['host_key_mismatch', [], undefined]);
    expect(() => next.put(put(A, 'value-a-canary'))).toThrow(
      expect.objectContaining({ code: 'vault.host_key_mismatch' }) as Error,
    );
    // Nobody heard it yet, so the next Core says it again.
    expect(next.enable({ rotate: false })).toBe('created');
    expect(vault().state()).toBe('host_key_mismatch');
    next.told();
    next.put(put(A, 'value-a-canary'));
    expect([next.state(), read(next)]).toEqual(['ok', ['value-a-canary']]);
  });
});
