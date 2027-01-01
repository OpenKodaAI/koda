import { isContractProcedure, type AnyContractProcedure } from '@orpc/contract';
import { describe, expect, it } from 'vitest';
import type * as z from 'zod';
import { carriesSecretValue } from '../entities/vault';
import { resolveMeta, type ProcedureMeta } from '../procedure-meta';
import { isValidTopic } from '../topics';
import { VAULT_SENSITIVE_PROCEDURES, vaultContract, vaultMeta } from './vault';

const ULID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const SEC = `sec_${ULID}`;
const SFM = `sfm_${ULID}`;

function procedures(router: object, prefix = ''): [string, AnyContractProcedure][] {
  return Object.entries(router).flatMap(([key, value]: [string, unknown]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    if (isContractProcedure(value)) return [[path, value] as [string, AnyContractProcedure]];
    return typeof value === 'object' && value !== null ? procedures(value, path) : [];
  });
}

const all = procedures(vaultContract);
const metaOf = (path: string): ProcedureMeta => vaultMeta[path as keyof typeof vaultMeta];

function schemaOf(path: string, which: 'inputSchema' | 'outputSchema'): z.ZodType {
  const found = all.find(([p]) => p === path);
  const schema = found?.[1]['~orpc'][which];
  if (!schema) throw new Error(`no ${which} for ${path}`);
  return schema as unknown as z.ZodType;
}

const input = (path: string) => schemaOf(path, 'inputSchema');
const output = (path: string) => schemaOf(path, 'outputSchema');

describe('vault contract metadata (L03 §3, L01 §3.2)', () => {
  it('declares the 18 procedures of M1 and `setAllowOnHosts` of M10, each with metadata', () => {
    const paths = all.map(([p]) => p).sort();
    expect(paths).toHaveLength(19);
    expect(paths).toEqual(Object.keys(vaultMeta).sort());
    for (const deferred of [
      'media.listHosts',
      'media.addHost',
      'media.removeHost',
      'media.allowOnce',
      'links.preview',
      'frames.register',
    ]) {
      expect(paths).not.toContain(deferred);
    }
  });

  it('marks exactly the L03 §3 list sensitive', () => {
    const sensitive = Object.entries(vaultMeta)
      .filter(([, m]) => resolveMeta(m).sensitive)
      .map(([p]) => p)
      .sort();
    expect(sensitive).toEqual([...VAULT_SENSITIVE_PROCEDURES].sort());
  });

  it('marks sensitive every procedure whose schemas carry a secret value or passphrase (AC 46)', () => {
    for (const [path] of all) {
      const carries = carriesSecretValue(input(path)) || carriesSecretValue(output(path));
      if (carries) expect(resolveMeta(metaOf(path)).sensitive, path).toBe(true);
    }
    // The detector itself finds the fields the list is about.
    for (const path of ['vault.setup', 'vault.unlock', 'secrets.set', 'secrets.submitRequested']) {
      expect(carriesSecretValue(input(path)), path).toBe(true);
    }
    expect(carriesSecretValue(output('secrets.reveal'))).toBe(true);
    expect(carriesSecretValue(output('secrets.list'))).toBe(false);
  });

  it('follows L03 §3 access: remote-allowed only for status, lists and cancel', () => {
    const remote = Object.entries(vaultMeta)
      .filter(([, m]) => m.access !== 'local-only')
      .map(([p]) => p)
      .sort();
    expect(remote).toEqual([
      'folders.list',
      'secrets.cancelRequested',
      'secrets.list',
      'vault.status',
    ]);
    expect(resolveMeta(vaultMeta['secrets.cancelRequested']).scope).toBe('chat');
    for (const p of ['vault.status', 'secrets.list', 'folders.list'] as const) {
      expect(resolveMeta(vaultMeta[p]).scope).toBe('read');
    }
    for (const p of ['secrets.reveal', 'secrets.copy', 'secrets.submitRequested', 'audit.list']) {
      expect(metaOf(p).access, p).toBe('local-only');
    }
  });

  it('declares unlock, reveal and copy idempotent and every other command not', () => {
    const idempotentCommands = Object.entries(vaultMeta)
      .filter(([, m]) => m.kind === 'command' && resolveMeta(m).idempotent)
      .map(([p]) => p)
      .sort();
    expect(idempotentCommands).toEqual(['secrets.copy', 'secrets.reveal', 'vault.unlock']);
  });

  it('has kinds matching L03 §3 and valid topics on the queries', () => {
    for (const [path, m] of Object.entries(vaultMeta)) {
      const resolved = resolveMeta(m);
      const isQuery = ['vault.status', 'secrets.list', 'folders.list', 'audit.list'].includes(path);
      expect(resolved.kind, path).toBe(isQuery ? 'query' : 'command');
      for (const topic of resolved.topics({})) expect(isValidTopic(topic), topic).toBe(true);
    }
    expect(resolveMeta(vaultMeta['vault.status']).topics({})).toEqual(['vault']);
  });
});

describe('vault.* inputs (L03 §3, §4.1, §5.1–5.2)', () => {
  it('vault.setup takes safe-storage or a passphrase, and accepts an ignored idempotency key', () => {
    const s = input('vault.setup');
    expect(s.safeParse({ method: 'safe-storage' }).success).toBe(true);
    expect(s.safeParse({ method: 'passphrase', passphrase: 'correct horse battery' }).success).toBe(
      true,
    );
    expect(s.safeParse({ method: 'passphrase' }).success).toBe(false);
    expect(s.safeParse({ method: 'keyfile' }).success).toBe(false);
    expect(
      s.safeParse({ method: 'safe-storage', passphrase: 'correct horse battery' }).success,
    ).toBe(false);
    expect(s.safeParse({ method: 'safe-storage', idempotencyKey: ULID }).success).toBe(true);
  });

  it('leaves the 12-character rule to the handler (vault.weak_passphrase)', () => {
    expect(
      input('vault.setup').safeParse({ method: 'passphrase', passphrase: 'short' }).success,
    ).toBe(true);
    expect(input('vault.setup').safeParse({ method: 'passphrase', passphrase: '' }).success).toBe(
      false,
    );
    expect(input('vault.unlock').safeParse({ passphrase: 'x'.repeat(1_025) }).success).toBe(false);
  });

  it('vault.unlock takes exactly one of passphrase, recoveryPassphrase, retryKeychain', () => {
    const s = input('vault.unlock');
    expect(s.safeParse({ passphrase: 'p' }).success).toBe(true);
    expect(s.safeParse({ recoveryPassphrase: 'p' }).success).toBe(true);
    expect(s.safeParse({ retryKeychain: true }).success).toBe(true);
    expect(s.safeParse({ retryKeychain: false }).success).toBe(false);
    expect(s.safeParse({}).success).toBe(false);
    expect(s.safeParse({ passphrase: 'p', recoveryPassphrase: 'q' }).success).toBe(false);
  });

  it('vault.setRecoveryPassphrase sets or removes', () => {
    const s = input('vault.setRecoveryPassphrase');
    expect(s.safeParse({ passphrase: 'p' }).success).toBe(true);
    expect(s.safeParse({ remove: true }).success).toBe(true);
    expect(s.safeParse({}).success).toBe(false);
  });

  it('vault.rekey refuses recoveryPassphrase together with dropRecovery', () => {
    const s = input('vault.rekey');
    expect(s.safeParse({}).success).toBe(true);
    expect(s.safeParse({ passphrase: 'p', recoveryPassphrase: 'r' }).success).toBe(true);
    expect(s.safeParse({ passphrase: 'p', dropRecovery: true }).success).toBe(true);
    expect(s.safeParse({ recoveryPassphrase: 'r', dropRecovery: true }).success).toBe(false);
    expect(s.safeParse({ dropRecovery: false }).success).toBe(false);
    expect(
      output('vault.rekey').safeParse({ value: { ok: true, rewrapped: 3 }, changeSeq: 1 }).success,
    ).toBe(true);
  });

  it("vault.reset needs confirm: 'RESET'", () => {
    const s = input('vault.reset');
    expect(s.safeParse({ confirm: 'RESET' }).success).toBe(true);
    expect(s.safeParse({ confirm: 'reset' }).success).toBe(false);
    expect(s.safeParse({}).success).toBe(false);
  });

  it('vault.status reports the §4.1 states', () => {
    const s = output('vault.status');
    expect(
      s.safeParse({
        state: 'unreadable',
        method: 'safe-storage',
        backend: 'gnome_libsecret',
        recoverySet: true,
        keyCreatedAt: '2026-12-11T10:00:00.000Z',
      }).success,
    ).toBe(true);
    expect(
      s.safeParse({
        state: 'uninitialized',
        method: null,
        backend: null,
        recoverySet: false,
        keyCreatedAt: null,
      }).success,
    ).toBe(true);
    expect(
      s.safeParse({
        state: 'open',
        method: null,
        backend: null,
        recoverySet: false,
        keyCreatedAt: null,
      }).success,
    ).toBe(false);
  });
});

describe('secrets.* (L03 §3, §5.3–5.4)', () => {
  it('secrets.set validates ids, kinds, labels and origins', () => {
    const s = input('secrets.set');
    const ok = { kind: 'api-key', label: 'Anthropic key', value: 'sk-ant-xyz' };
    expect(s.safeParse(ok).success).toBe(true);
    expect(s.safeParse({ ...ok, id: SEC, expectedRev: 2 }).success).toBe(true);
    expect(s.safeParse({ ...ok, id: 'prv_123' }).success).toBe(false);
    // Only the Core writes these (L23 §5.4).
    expect(s.safeParse({ ...ok, kind: 'token' }).success).toBe(false);
    expect(s.safeParse({ ...ok, ownerKind: 'computer', ownerId: 'x' }).success).toBe(false);
    expect(s.safeParse({ ...ok, label: '' }).success).toBe(false);
    expect(s.safeParse({ ...ok, label: 'x'.repeat(201) }).success).toBe(false);
    expect(s.safeParse({ ...ok, expectedRev: 0 }).success).toBe(false);
    expect(s.safeParse({ ...ok, allowedOrigins: ['https://github.com'] }).success).toBe(true);
    expect(s.safeParse({ ...ok, allowedOrigins: ['https://*.example.com:8443'] }).success).toBe(
      true,
    );
    expect(s.safeParse({ ...ok, allowedOrigins: ['https://github.com/path'] }).success).toBe(false);
    expect(s.safeParse({ ...ok, allowedOrigins: ['https://u@github.com'] }).success).toBe(false);
    expect(s.safeParse({ ...ok, extra: 1 }).success).toBe(false);
  });

  it('secrets.set lets a value over 64 KiB through to the handler (secret.too_large)', () => {
    const s = input('secrets.set');
    const base = { kind: 'password', label: 'L' };
    expect(s.safeParse({ ...base, value: 'x'.repeat(65_537) }).success).toBe(true);
    expect(s.safeParse({ ...base, value: 'x'.repeat(65_536 * 4 + 1) }).success).toBe(false);
  });

  it('secrets.set returns a secret:// ref and never a value', () => {
    const s = output('secrets.set');
    expect(
      s.safeParse({ value: { ref: `secret://${SEC}`, hint: 'sk-ant-…4f2a' }, changeSeq: 4 })
        .success,
    ).toBe(true);
    expect(s.safeParse({ value: { ref: SEC, hint: null }, changeSeq: 4 }).success).toBe(false);
  });

  it('secrets.list filters by owner and returns metadata pages', () => {
    const s = input('secrets.list');
    expect(s.safeParse({}).success).toBe(true);
    expect(s.safeParse({ ownerKind: 'provider', ownerId: 'prv_x', cursor: 'c' }).success).toBe(
      true,
    );
    expect(s.safeParse({ cursor: '' }).success).toBe(false);
    const item = {
      id: SEC,
      kind: 'api-key',
      label: 'Key',
      hint: null,
      ownerKind: null,
      ownerId: null,
      allowedOrigins: null,
      requestedByAgent: null,
      status: 'orphaned',
      revealable: true,
      allowOnHosts: false,
      expiresAt: null,
      lastUsedAt: null,
      updatedAt: '2026-12-11T10:00:00.000Z',
      rev: 1,
    };
    expect(output('secrets.list').safeParse({ items: [item], nextCursor: null }).success).toBe(
      true,
    );
    expect(
      output('secrets.list').safeParse({ items: [{ ...item, status: 'gone' }], nextCursor: null })
        .success,
    ).toBe(false);
  });

  it('secrets.delete, reveal and copy take a sec_ id', () => {
    for (const p of ['secrets.delete', 'secrets.reveal', 'secrets.copy']) {
      expect(input(p).safeParse({ id: SEC }).success, p).toBe(true);
      expect(input(p).safeParse({ id: `secret://${SEC}` }).success, p).toBe(false);
    }
  });

  it('secrets.createForm takes 1–8 uniquely named fields and a known target', () => {
    const s = input('secrets.createForm');
    const field = {
      name: 'apiKey',
      label: 'API key',
      kind: 'secret',
      required: true,
      secretKind: 'api-key',
    };
    const ok = { purposeKey: 'providers.add_key', fields: [field], target: { kind: 'host' } };
    expect(s.safeParse(ok).success).toBe(true);
    expect(
      s.safeParse({ ...ok, target: { kind: 'provider-credential', id: 'prv_x' } }).success,
    ).toBe(true);
    expect(s.safeParse({ ...ok, target: { kind: 'agent' } }).success).toBe(false);
    expect(s.safeParse({ ...ok, fields: [] }).success).toBe(false);
    const many = Array.from({ length: 9 }, (_, i) => ({ ...field, name: `f${i}` }));
    expect(s.safeParse({ ...ok, fields: many }).success).toBe(false);
    expect(s.safeParse({ ...ok, fields: many.slice(0, 8) }).success).toBe(true);
    expect(s.safeParse({ ...ok, fields: [field, field] }).success).toBe(false);
    expect(s.safeParse({ ...ok, fields: [{ ...field, name: 'a b' }] }).success).toBe(false);
    expect(
      output('secrets.createForm').safeParse({ value: { requestId: SFM }, changeSeq: 1 }).success,
    ).toBe(true);
  });

  it('secrets.submitRequested takes one value or a record of at most 8', () => {
    const s = input('secrets.submitRequested');
    expect(s.safeParse({ requestId: SFM, value: 'v' }).success).toBe(true);
    expect(s.safeParse({ requestId: SFM, values: { user: 'u', pass: 'p' } }).success).toBe(true);
    expect(s.safeParse({ requestId: SFM, value: 'v', values: { a: 'b' } }).success).toBe(false);
    expect(s.safeParse({ requestId: SFM }).success).toBe(false);
    expect(s.safeParse({ requestId: SEC, value: 'v' }).success).toBe(false);
    const nine = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`f${i}`, 'v']));
    expect(s.safeParse({ requestId: SFM, values: nine }).success).toBe(false);
    expect(
      output('secrets.submitRequested').safeParse({
        value: { ok: true, refs: { apiKey: `secret://${SEC}` } },
        changeSeq: 2,
      }).success,
    ).toBe(true);
  });

  it('secrets.cancelRequested takes the sfm_ id', () => {
    expect(input('secrets.cancelRequested').safeParse({ requestId: SFM }).success).toBe(true);
    expect(input('secrets.cancelRequested').safeParse({ requestId: 'x' }).success).toBe(false);
  });
});

describe('folders.* and audit.list (L03 §3, §5.12, §5.13)', () => {
  it('accepts absolute NFC paths without NUL up to 4 096 bytes', () => {
    const s = input('folders.trust');
    expect(s.safeParse({ path: '/home/u/project' }).success).toBe(true);
    expect(s.safeParse({ path: 'C:\\Users\\u\\project' }).success).toBe(true);
    expect(s.safeParse({ path: '\\\\server\\share\\p' }).success).toBe(true);
    expect(s.safeParse({ path: 'relative/dir' }).success).toBe(false);
    expect(s.safeParse({ path: '/a\0b' }).success).toBe(false);
    expect(s.safeParse({ path: '/caf\u0065\u0301' }).success).toBe(false); // NFD
    expect(s.safeParse({ path: `/${'é'.repeat(2_048)}` }).success).toBe(false); // 4 097 bytes
    expect(input('folders.untrust').safeParse({ path: '/home/u/project' }).success).toBe(true);
  });

  it('folders.trust returns the realpath and the config files found', () => {
    expect(
      output('folders.trust').safeParse({
        value: { path: '/home/u/p', configFiles: ['AGENTS.md', '.mcp.json'] },
        changeSeq: 3,
      }).success,
    ).toBe(true);
    expect(
      output('folders.list').safeParse({
        items: [{ path: '/home/u/p', grantedAt: '2026-12-11T10:00:00.000Z' }],
      }).success,
    ).toBe(true);
  });

  it('audit.list takes a cursor and an ordered time range', () => {
    const s = input('audit.list');
    expect(s.safeParse({}).success).toBe(true);
    expect(
      s.safeParse({ from: '2026-01-01T00:00:00Z', to: '2026-01-01T00:00:00.000Z' }).success,
    ).toBe(true);
    expect(s.safeParse({ from: '2026-02-01T00:00:00Z', to: '2026-01-01T00:00:00Z' }).success).toBe(
      false,
    );
    expect(s.safeParse({ from: 'yesterday' }).success).toBe(false);
    const row = {
      id: `evt_${ULID}`,
      seq: 7,
      name: 'secret.revealed',
      at: '2026-12-11T10:00:00.000Z',
      principal: 'local-desktop',
      entityKind: 'secret',
      entityId: SEC,
      origin: null,
      payload: { secretId: SEC, kind: 'api-key', label: 'Key', ownerKind: null, ownerId: null },
    };
    expect(output('audit.list').safeParse({ items: [row], nextCursor: null }).success).toBe(true);
  });
});
