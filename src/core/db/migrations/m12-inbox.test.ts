import { expect, it } from 'vitest';
import { migratedTestDb } from '../testing';
import { runMigrations } from '../migrate';
import { MIGRATIONS } from '.';

const ID = '20270102000500_inbox_settled';

it('L25 AC 46: what an earlier Koda kept in the inbox is tidy after the update', () => {
  const t = migratedTestDb({ migrations: MIGRATIONS.filter(({ id }) => id < ID) });
  try {
    t.db.conn.pragma('foreign_keys = OFF');
    const insert = t.db.conn.prepare(
      `insert into inbox_items (id, kind, title_key, href, coalesce_key, approval_id, event_seq, at,
         read_at, created_at)
       values (@id, @kind, 'k', '/settings/safety', @key, @approval, 0, @at, @read, 0)`,
    );
    const add = (
      id: string,
      kind: string,
      more: { key?: string; approval?: string; at?: number; read?: number } = {},
    ) => insert.run({ key: null, approval: null, at: 1, read: null, id, kind, ...more });
    for (let n = 0; n < 9; n++) add(`answered-${n}`, 'decision', { approval: `apr-${n}`, read: 2 });
    // It waits still: the boot writes it again, in words.
    add('open', 'decision', { approval: 'apr-open' });
    add('form', 'decision');
    add('old-news', 'finished', { key: 'finished:c', at: 1, read: 2 });
    add('read-news', 'finished', { key: 'finished:c', at: 3, read: 4 });
    add('other-news', 'finished', { key: 'finished:d', at: 1, read: 2 });
    add('agents', 'failed', { key: 'integrity:agents', at: 1 });
    add('rules', 'failed', { key: 'integrity:guardrail_rules', at: 2 });
    add('seen', 'failed', { key: 'integrity:budgets', at: 3, read: 4 });
    runMigrations(t.db, {
      migrations: MIGRATIONS,
      appVersion: 'test',
      clock: t.clock,
      logger: t.logger,
      backupDir: t.dir,
      dbFile: t.file,
    });
    expect(
      t.db.conn.prepare('select id, coalesce_key as key, href from inbox_items order by id').all(),
    ).toEqual([
      { id: 'form', key: null, href: '/settings/safety' },
      { id: 'other-news', key: 'finished:d', href: '/settings/safety' },
      { id: 'read-news', key: 'finished:c', href: '/settings/safety' },
      { id: 'rules', key: 'integrity', href: '/settings/safety?show=integrity' },
    ]);
  } finally {
    t.close();
  }
});
