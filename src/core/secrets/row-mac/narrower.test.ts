import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../../db/testing';
import type { Secrets } from '../create-secrets';
import { canonicalRow } from '../covered-rows';
import { budgetsEntry, guardrailStateEntry } from './entries/guardrails';
import { toolDefinitionsEntry } from './entries/others';
import { narrowerSetting } from './entries/sets';
import { boot, eventsNamed, seedBootFacts, setUp, signedWrite, unlock } from './test-harness';

/**
 * adv-m3 tools #1 (L03 §5.14 item 1): "an overlay row can only narrow, whoever wrote it". List
 * settings are compared as sets and every value is parsed with the setting's schema, so a foreign
 * overlay row with a list of a "narrower" length but different content never reaches a signed row.
 */

let t: MigratedTestDb;
let s: Secrets | undefined;

beforeEach(() => {
  t = migratedTestDb();
  seedBootFacts(t.db);
});
afterEach(() => {
  s?.close();
  s = undefined;
  t.close();
});

async function signedSetting(key: string, value: string) {
  if (!s) throw new Error('boot first');
  await signedWrite(s, t.db, 'settings', { key, value }, (conn, mac) => {
    conn
      .prepare(
        "insert into settings (key, value, updated_at, updated_by, mac) values (?, ?, 0, 'local-desktop', ?) on conflict(key) do update set value=excluded.value, mac=excluded.mac",
      )
      .run(key, value, mac);
  });
}

/** A row in the uncovered overlay as any process that can write `koda.db` would add it. */
function foreignOverlay(key: string, value: string) {
  t.db.conn
    .prepare(
      `insert into guardrail_narrowings (tbl, row_key, col, value, at, by)
       values ('settings', ?, 'value', ?, 0, 'local-desktop')`,
    )
    .run(key, JSON.stringify(value));
}

const stored = (key: string) =>
  t.db.conn.prepare('select value from settings where key = ?').pluck().get(key) as string;

const effective = (key: string) =>
  s?.rowMac.reader.effective('settings', { key, value: stored(key) })?.value;

describe('overlay narrowing is set-based and schema-checked (adv-m3 tools #1)', () => {
  it.each(['mac_mismatch', 'unsigned', 'replayed'])(
    'L26 AC 24: a widened setting with cause %s resets once and is signed at its default',
    async (cause) => {
      s = await boot(t);
      await setUp(s);
      const key = 'guardrails.limits.identicalCalls';
      const mac = () =>
        String(t.db.conn.prepare('select mac from settings where key=?').pluck().get(key));
      await signedSetting(key, '9');
      const old = mac();
      await signedSetting(key, '2');
      const current = mac();
      expect(old).not.toBe(current);
      const invalid = cause === 'replayed' ? old : cause === 'unsigned' ? 'unsigned' : current;
      t.db.conn.prepare("update settings set value='9', mac=? where key=?").run(invalid, key);
      s.close();
      s = await boot(t);
      await unlock(s);
      expect(stored(key)).toBe('3');
      const entry = s.coveredRows.get('settings');
      if (!entry) throw new Error('Missing settings entry');
      const bytes = canonicalRow(entry, { key, value: stored(key) });
      expect(s.vault.verifyRowMac('settings', key, bytes, mac())).toBe(true);
      expect(eventsNamed(t.db, 'row_mac.invalid')).toEqual([
        expect.objectContaining({ table: 'settings', id: key, action: 'reset_to_default', cause }),
      ]);
    },
  );

  it('a shorter sandboxReadExtra list with other content does not replace the stored list', async () => {
    s = await boot(t);
    await setUp(s);
    await signedSetting('guardrails.sandboxReadExtra', '["/a","/b"]');
    foreignOverlay('guardrails.sandboxReadExtra', '["/"]');
    // Before the merge, decisions read the narrower: the intersection (nothing in common).
    expect(JSON.parse(String(effective('guardrails.sandboxReadExtra')))).toEqual([]);
    s.close();
    s = await boot(t);
    await unlock(s); // the merge
    expect(JSON.parse(stored('guardrails.sandboxReadExtra'))).toEqual([]);
  });

  it('a longer denylistExtra junk list does not drop the stored entries', async () => {
    s = await boot(t);
    await setUp(s);
    await signedSetting('guardrails.denylistExtra', '["~/secret","~/keys"]');
    foreignOverlay('guardrails.denylistExtra', '["x1","x2","x3"]');
    s.close();
    s = await boot(t);
    await unlock(s);
    expect(JSON.parse(stored('guardrails.denylistExtra'))).toEqual([
      '~/secret',
      '~/keys',
      'x1',
      'x2',
      'x3',
    ]);
  });

  it('an out-of-range or malformed value for a `lower` key is never merged', async () => {
    s = await boot(t);
    await setUp(s);
    await signedSetting('guardrails.tasks.maxChainDepth', '2');
    await signedSetting('guardrails.limits.identicalCalls', '9');
    foreignOverlay('guardrails.tasks.maxChainDepth', '0'); // below the schema's minimum of 1
    foreignOverlay('guardrails.limits.identicalCalls', '"abc"');
    s.close();
    s = await boot(t);
    await unlock(s);
    expect(stored('guardrails.tasks.maxChainDepth')).toBe('2');
    expect(stored('guardrails.limits.identicalCalls')).toBe('9');
  });

  it.each([
    ['guardrails.denylistExtra', '["a","b"]', '["c"]', '["a","b","c"]'],
    ['guardrails.denylistExtra', '["a","b"]', '["b","a","c"]', '["b","a","c"]'],
    ['guardrails.denylistExtra', '["a","b"]', '["a"]', '["a","b"]'],
    ['guardrails.denylistExtra', '["a"]', '{"x":1}', '["a"]'],
    ['guardrails.sandboxReadExtra', '["/a","/b"]', '["/"]', '[]'],
    ['guardrails.sandboxReadExtra', '["/a","/b"]', '["/b"]', '["/b"]'],
    ['guardrails.sandboxReadExtra', '["/a"]', '["/a","/b"]', '["/a"]'],
    ['guardrails.sandboxReadExtra', '["/a"]', '["relative"]', '["/a"]'],
    ['guardrails.tasks.maxChainDepth', '2', '1', '1'],
    ['guardrails.tasks.maxChainDepth', '2', '0', '2'],
    ['guardrails.tasks.maxChainDepth', '2', '"1"', '2'],
    ['guardrails.auditRetentionDays', '90', '365', '365'],
    ['guardrails.auditRetentionDays', '90', '99999', '90'],
  ])('narrowerSetting(%s, %s, %s) = %s', (key, a, b, expected) => {
    const result = narrowerSetting(key, a, b);
    expect(JSON.parse(String(result))).toEqual(JSON.parse(expected));
  });

  it('non-list columns: a value outside the column domain never wins', () => {
    expect(guardrailStateEntry.narrower('kill_engaged', 1, 7)).toBe(1);
    expect(guardrailStateEntry.narrower('kill_engaged', 0, 1)).toBe(1);
    expect(budgetsEntry.narrower('enabled', 1, 5)).toBe(1);
    expect(budgetsEntry.narrower('limit_micro_usd', 5_000_000, 'abc')).toBe(5_000_000);
    expect(budgetsEntry.narrower('limit_micro_usd', 5_000_000, 10)).toBe(10);
  });

  it('tool class overrides compare as sets: the union narrows, unknown classes never win', () => {
    const n = (a: string | null, b: string | null) =>
      toolDefinitionsEntry.narrower('classes_override', a, b);
    expect(n('["read","write"]', '["execute"]')).toBe('["read","write","execute"]');
    expect(n('["read","write"]', '["read"]')).toBe('["read","write"]');
    expect(n(null, '["read"]')).toBe('["read"]');
    expect(n('["read"]', null)).toBe('["read"]');
    expect(n('["read"]', '["root"]')).toBe('["read"]');
  });

  it('adv-m3 tools #23: a native tool override survives a reset whatever the classes cache says', () => {
    const found = {
      name: 'read_file',
      origin: 'native',
      // A writer set the uncovered cache so the override no longer "contains" it.
      classes: '["read","send","delete","execute"]',
      classes_override: '["read","send"]',
      enabled: 1,
    };
    expect(toolDefinitionsEntry.sanitize(found).row?.classes_override).toBe('["read","send"]');
    const mcp = { ...found, origin: 'mcp' };
    expect(toolDefinitionsEntry.sanitize(mcp).row?.classes_override).toBeNull();
  });
});
