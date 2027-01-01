import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { usageHarness, type UsageHarness } from './testing';

/** Static and schema checks of the ledger (L21 §2.1, §5.3; AC 20, AC 21 ledger half). */

const CORE = join(import.meta.dirname, '..');
/** The only columns a statement may ever rewrite: the derived ones (time-zone rebuild, §5.6). */
const DERIVED = new Set(['local_bucket', 'local_weekday']);

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

describe('ledger immutability', () => {
  it('L21 AC 20: no statement in the Core updates a fact column of usage_events', () => {
    const offenders: string[] = [];
    for (const file of sources(CORE)) {
      const text = readFileSync(file, 'utf8');
      for (const match of text.matchAll(
        /update\s+usage_events\s+set\s+([\s\S]*?)(?:\bwhere\b|`|'|"|;)/gi,
      )) {
        const assigned = [...(match[1] ?? '').matchAll(/(\w+)\s*=/g)].map((m) => m[1] ?? '');
        const facts = assigned.filter((column) => !DERIVED.has(column.toLowerCase()));
        if (facts.length > 0 || assigned.length === 0)
          offenders.push(`${relative(CORE, file)}: ${facts.join(', ') || 'unparsed'}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('L21 AC 20: the check catches an update of a fact column', () => {
    const sample =
      'db.prepare(`UPDATE usage_events SET cost_micro = 0, local_bucket = ? WHERE id = ?`)';
    const match = /update\s+usage_events\s+set\s+([\s\S]*?)(?:\bwhere\b|`)/i.exec(sample);
    const assigned = [...(match?.[1] ?? '').matchAll(/(\w+)\s*=/g)].map((m) => m[1]);
    expect(assigned.filter((c) => c !== undefined && !DERIVED.has(c))).toEqual(['cost_micro']);
  });
});

describe('the billed/equivalent split in the schema', () => {
  let h: UsageHarness;
  afterEach(() => h.close());

  interface Column {
    name: string;
    hidden: number;
  }

  it('L21 AC 21 (ledger half): no stored or generated column adds billed and equivalent', () => {
    h = usageHarness();
    const conn = h.db.conn;
    const moneyColumns = (table: string) =>
      (conn.pragma(`table_xinfo(${table})`) as Column[])
        .map((c) => c.name)
        .filter((name) => /(_micro|_usd|total_cost|spend)$/i.test(name));
    expect(moneyColumns('usage_events').sort()).toEqual([
      'billed_micro',
      'cost_micro',
      'equivalent_micro',
    ]);
    expect(moneyColumns('usage_hourly').sort()).toEqual(['billed_micro', 'equivalent_micro']);

    const generated = (conn.pragma('table_xinfo(usage_events)') as Column[])
      .filter((c) => c.hidden === 2 || c.hidden === 3)
      .map((c) => c.name)
      .sort();
    expect(generated).toEqual(['billed_micro', 'equivalent_micro', 'tokens_total']);

    const sql = String(
      conn.prepare("select sql from sqlite_schema where name = 'usage_events'").pluck().get(),
    );
    const expr = (column: string) =>
      new RegExp(`${column}\\s+INTEGER GENERATED ALWAYS AS \\(([\\s\\S]*?)\\) STORED`).exec(
        sql,
      )?.[1] ?? '';
    expect(expr('billed_micro')).toMatch(/'api'/);
    expect(expr('billed_micro')).not.toMatch(/subscription/);
    expect(expr('equivalent_micro')).toMatch(/'subscription'/);
    expect(expr('equivalent_micro')).not.toMatch(/'api'/);
    expect(expr('tokens_total')).not.toMatch(/micro/);
  });
});
