import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AGENT_PERMISSION_MODES,
  EXTERNAL_MEMORY_LEVELS,
  MASCOT_ACCESSORIES,
  MASCOT_HUES,
  MASCOT_SHAPES,
} from '@koda/contracts/entities/agent';
import { migratedTestDb, type MigratedTestDb } from '../testing';

/** The `agents` CHECK lists accept every value the contract defines (L10 §2). */
let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

function insertAgent(id: string, column: string, value: string) {
  const row: Record<string, unknown> = {
    id,
    name: id,
    name_key: id,
    role: 'Writer',
    mascot_seed: 's',
    mascot_shape: 'circle',
    mascot_hue: 'coral',
    output_dir: '/out',
    sort_key: 1,
    created_at: 0,
    updated_at: 0,
    [column]: value,
  };
  const cols = Object.keys(row);
  t.db.conn
    .prepare(
      `insert into agents (${cols.join(', ')}) values (${cols.map((c) => `@${c}`).join(', ')})`,
    )
    .run(row);
}

describe('agents CHECK lists match the contract enums', () => {
  const lists: [string, readonly string[]][] = [
    ['mascot_shape', MASCOT_SHAPES],
    ['mascot_hue', MASCOT_HUES],
    ['mascot_accessory', MASCOT_ACCESSORIES],
    ['perm_mode', AGENT_PERMISSION_MODES],
    ['external_memory', EXTERNAL_MEMORY_LEVELS],
  ];

  it.each(lists)('%s accepts every contract value', (column, values) => {
    for (const [i, value] of values.entries()) insertAgent(`agt_${i}`, column, value);
    expect(t.db.conn.prepare('select count(*) from agents').pluck().get()).toBe(values.length);
    expect(() => insertAgent('agt_bad', column, 'not-a-value')).toThrow(/CHECK/);
  });
});
