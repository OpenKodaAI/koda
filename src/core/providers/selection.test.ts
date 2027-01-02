import { PROVIDER_LIMITS } from '@koda/contracts/entities/provider';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ImportReportEndpointSchema,
  ImportReportItemSchema,
} from '@koda/contracts/entities/storage';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { providersImportSanitizer } from './import-sanitizer';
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
const seeded = (brand: string) => {
  const row = f()
    .list({}, LOCAL)
    .find((p) => p.brand === brand);
  if (!row) throw new Error(`no ${brand} row`);
  return row.id;
};
const addKey = (connectionId: string, label: string) =>
  f().addCredential(
    { connectionId, kind: 'api-key', label, secretFormId: h.vault.form(`sk-${label}-0123456789`) },
    LOCAL,
  ).value.id;

function insertCli(connectionId: string): string {
  const id = 'crd_01JF0000000000000000000C01';
  db.db.write((tx) => {
    tx.conn
      .prepare(
        `insert into provider_credentials (id, connection_id, kind, label, runtime, created_at,
           updated_at) values (?, ?, 'cli', 'Subscription', 'claude-cli', 0, 0)`,
      )
      .run(id, connectionId);
  });
  return id;
}

describe('credential selection (L04 §5.2, §5.9)', () => {
  it('L04 AC 14: rotation moves to another api-key credential only if rotate_on_limit = 1', () => {
    const conn = seeded('anthropic');
    const a = addKey(conn, 'a');
    const b = addKey(conn, 'b');
    const c = addKey(conn, 'c');
    const select = (unavailable: string[]) =>
      h.providers.selection.selectCredential(conn, { credentialId: null }, new Set(unavailable))
        ?.id ?? null;
    expect(select([])).toBe(a);
    expect(select([a])).toBeNull();
    f().updateCredential({ id: c, rotateOnLimit: true }, LOCAL);
    expect(select([a])).toBe(c);
    expect(select([a, c])).toBeNull();
    f().updateCredential({ id: b, rotateOnLimit: true }, LOCAL);
    expect(select([a])).toBe(b);
    // A pin is honoured first.
    expect(h.providers.selection.selectCredential(conn, { credentialId: c })?.id).toBe(c);
  });

  it('L04 AC 32: concurrency is 2 runs for a cli default, 4 otherwise, unless set', () => {
    const anthropic = seeded('anthropic');
    const cli = insertCli(anthropic);
    db.db.write((tx) => {
      tx.conn
        .prepare('update provider_connections set default_credential_id = ? where id = ?')
        .run(cli, anthropic);
    });
    expect(h.providers.selection.concurrency(anthropic)).toEqual({
      maxInFlight: 4,
      maxConcurrentRuns: 2,
    });
    const openai = seeded('openai');
    addKey(openai, 'k');
    expect(h.providers.selection.concurrency(openai).maxConcurrentRuns).toBe(4);
    f().updateConnection({ id: anthropic, maxConcurrentRuns: 6, maxInFlight: 8 }, LOCAL);
    expect(h.providers.selection.concurrency(anthropic)).toEqual({
      maxInFlight: 8,
      maxConcurrentRuns: 6,
    });
  });
});

describe('seeded brand rows (L04 §2.1, R99)', () => {
  it('L04 §2.1: an API connection cannot duplicate a CLI-only subscription', () => {
    expect(() =>
      f().addConnection({ kind: 'catalog', name: 'Extra', brand: 'copilot' }, LOCAL),
    ).toThrow('rpc.invalid_input');
  });

  it.each(['name', 'limit'])(
    'L04 §2.1: an upgrade preserves existing connections at the %s boundary',
    (conflict) => {
      h.providers.stop();
      db.db.conn
        .prepare(
          "update provider_connections set removable=1, brand='custom', name=? where brand='copilot'",
        )
        .run(conflict === 'name' ? 'GITHUB COPILOT' : 'Custom connection');
      if (conflict === 'limit') {
        const count = f().list({}, LOCAL).length;
        for (let i = count; i < PROVIDER_LIMITS.connections; i++) {
          f().addConnection({ kind: 'catalog', brand: 'openai', name: 'API ' + i }, LOCAL);
        }
      }
      const before = f()
        .list({}, LOCAL)
        .map((row) => row.id);
      h.providers.start({ safeMode: false });
      expect(
        f()
          .list({}, LOCAL)
          .map((row) => row.id),
      ).toEqual(before);
    },
  );

  it('are created once at boot, in brand order, and cannot be removed', () => {
    const brands = f()
      .list({}, LOCAL)
      .map((p) => p.brand);
    expect(brands).toEqual([
      'anthropic',
      'openai',
      'google',
      'xai',
      'openrouter',
      'mistral',
      'deepseek',
      'ollama',
      'copilot',
      'kimi',
      'minimax',
      'qwen',
      'opencode',
    ]);
    h.providers.stop();
    h.providers.start({ safeMode: false });
    expect(
      f()
        .list({}, LOCAL)
        .map((p) => p.brand),
    ).toEqual(brands);
    expect(() => f().removeConnection({ id: seeded('openai') }, LOCAL)).toThrow(
      'provider.not_removable',
    );
  });
});

describe('vault unlock (L03 §4.1)', () => {
  it('L03 AC 58: an unlock with a provider secret publishes providers', () => {
    const conn = seeded('openai');
    addKey(conn, 'k');
    h.vault.lock();
    const head = db.feed.head();
    h.vault.unlock();
    const topics = db.db.conn
      .prepare('select topic from change_feed where change_seq > ?')
      .pluck()
      .all(head);
    expect(topics).toEqual(['providers']);
    expect(
      f()
        .list({}, LOCAL)
        .find((p) => p.id === conn)?.credentials[0]?.status,
    ).not.toBe('error');
  });
});

describe('import sanitizer (L02 §5.10)', () => {
  it('L02 AC 41: credentials lose their secret and test result; custom base URLs are listed as endpoints', () => {
    const conn = seeded('openai');
    const cred = addKey(conn, 'k');
    const custom = f().addConnection(
      { kind: 'custom', name: 'Lan', baseUrl: 'http://192.168.1.5:1234/v1' },
      LOCAL,
    ).value.id;
    const { items, endpoints } = db.db.write((tx) => ({
      items: providersImportSanitizer.sanitize(tx.conn),
      endpoints: providersImportSanitizer.endpoints(tx.conn),
    }));
    expect(items).toEqual([
      { kind: 'provider_credential', id: cred, labelKey: 'providers.import.credential_reset' },
    ]);
    for (const item of items) ImportReportItemSchema.parse(item);
    expect(endpoints).toEqual([{ connectionId: custom, baseUrl: 'http://192.168.1.5:1234/v1' }]);
    for (const e of endpoints) ImportReportEndpointSchema.parse(e);
    expect(db.db.conn.prepare('select secret_id, status from provider_credentials').all()).toEqual([
      { secret_id: null, status: 'untested' },
    ]);
  });
});
