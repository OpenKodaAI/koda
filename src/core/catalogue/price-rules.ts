import {
  PriceRuleSchema,
  type PriceRule,
  type PriceRuleSource,
} from '@koda/contracts/entities/price';
import type { Id } from '@koda/contracts/ids';
import type { Clock, IdGenerator } from '../kernel';
import type { Db, WriteTx } from '../db';
import type { CatalogueEntry } from './map-entry';
import type { PriceRuleVersion, PriceRules } from './ports';

/**
 * `price_rules` (L04 §2.5): append-only and versioned per catalogue key. Nothing here updates or
 * deletes a row, so a ledger row's `(id, version)` always names the rule it was priced with (L21
 * §5.10 invariant 10). The first version of a key starts at `effective_from = 0` (R102); later
 * versions take effect when they are fetched or entered.
 */

interface Row {
  id: Id<'prr'>;
  version: number;
  effective_from: number;
  source: PriceRuleSource;
  rule_json: string;
}

/** JSON with object keys sorted, so equal rules compare equal whatever their key order. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function toVersion(row: Row): PriceRuleVersion | null {
  const rule = PriceRuleSchema.safeParse(JSON.parse(row.rule_json));
  if (!rule.success) return null;
  return {
    id: row.id,
    version: row.version,
    source: row.source,
    effectiveFrom: row.effective_from,
    rule: rule.data,
  };
}

export interface PriceRuleStore extends PriceRules {
  /** The newest `user` version of `key`, if any. Its rule is null after `rule: null` (R5597). */
  lastUser(key: string): { id: Id<'prr'>; version: number; rule: PriceRule | null } | null;
  /** Appends version n+1 of `key` (version 1 at `effective_from = 0`). */
  append(
    tx: WriteTx,
    key: string,
    source: PriceRuleSource,
    /** Null takes the earlier `user` versions out of the choice. Every row stays. */
    rule: PriceRule | null,
  ): { id: Id<'prr'>; version: number };
  /**
   * Appends a `models.dev` version for every entry whose price differs from the key's newest
   * catalogue version (L04 §5.3 "New price values … create a new `price_rules` version").
   */
  syncCatalogue(
    tx: WriteTx,
    entries: Iterable<CatalogueEntry>,
  ): { id: Id<'prr'>; version: number; key: string }[];
}

export function createPriceRuleStore(deps: {
  db: Db;
  ids: IdGenerator;
  clock: Clock;
}): PriceRuleStore {
  const { db, ids, clock } = deps;
  const at = db.conn.prepare<{ key: string; when: number }, Row>(
    `SELECT id, version, effective_from, source, rule_json FROM price_rules
     WHERE catalogue_key = @key AND effective_from <= @when
       AND (source <> 'user' OR version > coalesce((SELECT max(version) FROM price_rules
         WHERE catalogue_key = @key AND effective_from <= @when AND source = 'user'
           AND rule_json = 'null'), 0))
     ORDER BY CASE source WHEN 'user' THEN 0 ELSE 1 END, effective_from DESC, version DESC
     LIMIT 1`,
  );
  const lastCatalogue = db.conn.prepare<[string], { rule_json: string }>(
    `SELECT rule_json FROM price_rules WHERE catalogue_key = ? AND source = 'models.dev'
     ORDER BY version DESC LIMIT 1`,
  );
  const lastUser = db.conn.prepare<[string], Row>(
    `SELECT id, version, effective_from, source, rule_json FROM price_rules
     WHERE catalogue_key = ? AND source = 'user' ORDER BY version DESC LIMIT 1`,
  );
  const maxVersion = db.conn.prepare<[string], { v: number | null }>(
    'SELECT MAX(version) AS v FROM price_rules WHERE catalogue_key = ?',
  );

  const priceRuleAt = (key: string, when: number) => {
    const row = at.get({ key, when });
    return row ? toVersion(row) : null;
  };

  const append: PriceRuleStore['append'] = (tx, key, source, rule) => {
    const last = maxVersion.get(key)?.v ?? 0;
    const version = last + 1;
    const id = ids.next('prr');
    const now = clock.now();
    tx.conn
      .prepare(
        `INSERT INTO price_rules (id, catalogue_key, version, effective_from, source, rule_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, key, version, version === 1 ? 0 : now, source, JSON.stringify(rule), now);
    return { id, version };
  };

  return {
    priceRuleAt,
    current: (key) => priceRuleAt(key, clock.now()),
    lastUser(key) {
      const row = lastUser.get(key);
      return row ? { id: row.id, version: row.version, rule: toVersion(row)?.rule ?? null } : null;
    },
    append,
    syncCatalogue(tx, entries) {
      const added: { id: Id<'prr'>; version: number; key: string }[] = [];
      for (const entry of entries) {
        if (!entry.price) continue;
        const last = lastCatalogue.get(entry.key);
        if (last && canonical(JSON.parse(last.rule_json)) === canonical(entry.price)) continue;
        added.push({ ...append(tx, entry.key, 'models.dev', entry.price), key: entry.key });
      }
      return added;
    },
  };
}
