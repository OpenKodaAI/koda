import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { createChangeFeed, MIGRATIONS, openDb, runMigrations } from '../../src/core/db';
import { seededRandom } from '../../src/core/kernel';
import { testKernel } from '../../src/core/kernel/testing';
import { insertChat } from './chat';
import { createContent } from './content';
import { insertKnowledge } from './knowledge';
import { idOf, type SeedSpec } from './spec';
import { insertUsage } from './usage';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const HUES = ['coral', 'honey', 'moss', 'mint', 'sky', 'iris'];
const SHAPES = ['circle', 'square', 'cloud', 'drop', 'star', 'bean'];
const STATES = ['backlog', 'planned', 'in-progress', 'in-review', 'done'] as const;

/**
 * Writes the rows of a seeded workspace into a new database. The rows are the ones that the
 * projections of a real history leave: there are no session events behind the messages. A Core
 * that opens the folder then builds the search index itself.
 */
export function buildDatabase(dir: string, spec: SeedSpec, now: number): void {
  const kernel = testKernel(now);
  const file = join(dir, 'koda.db');
  const db = openDb(file, kernel);
  try {
    runMigrations(db, {
      migrations: MIGRATIONS,
      appVersion: 'perf',
      clock: kernel.clock,
      logger: kernel.logger,
      backupDir: dir,
      dbFile: file,
    });
    const { conn } = db;
    conn.pragma('synchronous = off');
    const random = seededRandom(27);
    const content = createContent(random);
    db.write(() => insertAgents(conn, spec, now));
    insertChat(db, content, spec, now);
    insertUsage(db, random, spec, now);
    db.write(() => insertTasks(conn, content, spec, now));
    if (spec.chunks > 0) insertKnowledge(db, content, random, spec, now);
    // The feed has a head, as after real writes, so the index can hold a position in it.
    const feed = createChangeFeed({ db, clock: kernel.clock, bus: kernel.bus });
    db.write((tx) =>
      feed.append(tx, [{ topic: 'agents', entityId: idOf('agt', 1), op: 'upsert' }]),
    );
    // No ANALYZE here: Koda never runs one. The statistics of the empty tables behind the
    // full-text indexes would also make each write to an index read all of it.
    conn.pragma('wal_checkpoint(truncate)');
  } finally {
    db.close();
  }
}

type Content = ReturnType<typeof createContent>;

function insertAgents(conn: Database.Database, spec: SeedSpec, now: number): void {
  const since = now - 400 * DAY;
  conn
    .prepare(
      `insert into provider_connections (id, brand, name, created_at, updated_at)
       values (?, 'openai', 'Work', ?, ?)`,
    )
    .run(idOf('prv', 1), since, since);
  const agent = conn.prepare(
    `insert into agents (id, name, name_key, role, description, mascot_seed, mascot_shape,
       mascot_hue, output_dir, sort_key, created_at, updated_at)
     values (?, ?, ?, 'Keeper', 'Looks after one part of the work', ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (let n = 1; n <= spec.agents; n++)
    agent.run(
      idOf('agt', n),
      `Agent ${String(n)}`,
      `agent ${String(n)}`,
      `seed-${String(n)}`,
      SHAPES[n % SHAPES.length],
      HUES[n % HUES.length],
      `/koda-perf/agents/${String(n)}`,
      n,
      since,
      now - n * HOUR,
    );
}

function insertTasks(conn: Database.Database, content: Content, spec: SeedSpec, now: number): void {
  const task = conn.prepare(
    `insert into tasks (id, key_n, title, description, state_id, status, rank, priority,
       assignee_agent_id, origin_principal, created_at, updated_at, closed_at)
     values (?, ?, ?, ?, ?, ?, ?, 'medium', ?, 'local-desktop', ?, ?, ?)`,
  );
  for (let n = 1; n <= spec.tasks; n++) {
    const state = STATES[n % STATES.length] ?? 'planned';
    const at = now - n * HOUR;
    task.run(
      idOf('tsk', n),
      n,
      content.sentence().slice(0, 120),
      content.words(40),
      state,
      state,
      `U${String(n).padStart(7, '0')}`,
      idOf('agt', 1 + (n % spec.agents)),
      at,
      at,
      state === 'done' ? at : null,
    );
  }
  conn.prepare('update task_key_counter set last_n = ?').run(spec.tasks);
}
