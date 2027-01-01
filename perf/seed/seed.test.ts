import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { MessageBlockSchema } from '../../src/contracts/entities/message-blocks';
import { seededRandom } from '../../src/core/kernel';
import { tempDir } from '../../src/core/kernel/testing';
import { buildDatabase } from './build';
import { createContent } from './content';
import { idOf, LARGE, LONG_CONVERSATION, SMALL } from './spec';

const NOW = Date.UTC(2027, 0, 1);
const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0)) end();
});

function built() {
  const dir = tempDir('koda-seed-');
  const spec = { ...SMALL, messages: 300, long: 100, ledger: 700, chunks: 200, tasks: 10 };
  buildDatabase(dir.path, spec, NOW);
  const db = new Database(join(dir.path, 'koda.db'));
  ends.push(() => {
    db.close();
    dir.cleanup();
  });
  const one = (sql: string, ...args: unknown[]) =>
    db
      .prepare(sql)
      .pluck()
      .get(...args);
  return { spec, one };
}

describe('the seeded workspaces', () => {
  it('has the counts of L27 §5.1', () => {
    expect(SMALL).toMatchObject({ agents: 6, conversations: 20, messages: 2_000, ledger: 5_000 });
    expect(LARGE).toMatchObject({
      agents: 40,
      conversations: 2_000,
      messages: 200_000,
      long: 10_000,
      ledger: 1_000_000,
      chunks: 50_000,
      tasks: 300,
    });
  });

  it('writes exactly what its description says', () => {
    const { spec, one } = built();
    const count = (table: string) => one(`select count(*) from ${table}`);
    expect(count('agents')).toBe(spec.agents);
    expect(count('conversations')).toBe(spec.conversations);
    expect(count('messages')).toBe(spec.messages);
    expect(count(`messages where conversation_id = '${LONG_CONVERSATION}'`)).toBe(spec.long);
    expect(count('usage_events')).toBe(spec.ledger);
    expect(one('select sum("rows") from usage_hourly')).toBe(spec.ledger);
    const tokens = one('select sum(tokens_total) from usage_events');
    expect(one('select sum(tokens_total) from usage_hourly')).toBe(tokens);
    // Its calls are in their zone already, so a Core that opens it moves none.
    expect(one('select zone from usage_projection_state')).toBe('UTC');
    expect(count('knowledge_chunks')).toBe(spec.chunks);
    expect(count(`vec_chunks_${idOf('ems', 1)}_rowids`)).toBe(spec.chunks);
    expect(count('tasks')).toBe(spec.tasks);
    expect(one('pragma foreign_key_check')).toBeUndefined();
  });

  it('is the same data every time', () => {
    const [a, b] = [built(), built()];
    const text = 'select group_concat(blocks) from messages';
    expect(a.one(text)).toBe(b.one(text));
  });

  it('mixes the blocks of the long conversation as the document says, all of them valid', () => {
    const content = createContent(seededRandom(1));
    const count: Record<string, number> = {};
    for (let n = 0; n < 200; n++) {
      const block = MessageBlockSchema.parse(content.mixed(n));
      count[block.type] = (count[block.type] ?? 0) + 1;
      if (block.type === 'work') expect(block.calls).toHaveLength(5);
    }
    expect(count).toEqual({ text: 120, code: 30, work: 20, diff: 10, table: 20 });
  });
});
