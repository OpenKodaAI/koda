import type { Db } from './ports';
import { KodaError, type IdGenerator } from '../kernel';
import { join } from 'node:path';
import { tempDir, testKernel } from '../kernel/testing';
import { createChangeFeed } from './change-feed';
import { MIGRATIONS, SCHEMA_HEAD, type Migration } from './migrations';
import { runMigrations } from './migrate';
import { openDb } from './sqlite';

/**
 * Test helpers for the database. Test-only: not in `index.ts`. ESLint lets `*.test.ts` files of
 * any Core module import this file (and `core/api/testing.ts`), and nothing else.
 */

/** The newest migration id this binary knows (the `schema.head` after migrating). */
export { MIGRATIONS, SCHEMA_HEAD };

export interface MigratedTestDbOptions {
  /** Migrations to apply instead of the full list (e.g. a milestone's schema). */
  migrations?: readonly Migration[];
}

/** A migrated database in a temp dir with the fake kernel. Call `close()` in `afterEach`. */
export function migratedTestDb(options: MigratedTestDbOptions = {}) {
  const dir = tempDir();
  const kernel = testKernel();
  const file = join(dir.path, 'koda.db');
  const db = openDb(file, kernel);
  runMigrations(db, {
    migrations: options.migrations ?? MIGRATIONS,
    appVersion: 'test',
    clock: kernel.clock,
    logger: kernel.logger,
    backupDir: dir.path,
    dbFile: file,
  });
  const feed = createChangeFeed({ db, clock: kernel.clock, bus: kernel.bus });
  return {
    ...kernel,
    db,
    feed,
    file,
    dir: dir.path,
    close() {
      db.close();
      dir.cleanup();
    },
  };
}

export type MigratedTestDb = ReturnType<typeof migratedTestDb>;

/** An agent, a DM, a session and a running run (the FKs the run and taint rows need). */
export function seedToolRun(db: MigratedTestDb) {
  const agentId = db.ids.next('agt');
  const conversationId = db.ids.next('cnv');
  const sessionId = db.ids.next('ses');
  const runId = db.ids.next('run');
  db.db.write(({ conn }) => {
    conn
      .prepare(
        `insert into agents (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue,
           output_dir, sort_key, created_at, updated_at)
         values (?, 'Ada', ?, 'Writer', 's', 'bean', 'fog', '/out', 1, 0, 0)`,
      )
      .run(agentId, `ada-${agentId}`);
    conn
      .prepare(
        `insert into conversations (id, kind, title, lead_agent_id, created_at, updated_at)
         values (?, 'dm', 'Ada', ?, 0, 0)`,
      )
      .run(conversationId, agentId);
    conn
      .prepare(
        `insert into sessions (id, conversation_id, opened_reason, seed, created_at)
         values (?, ?, 'new', 'empty', 0)`,
      )
      .run(sessionId, conversationId);
    conn
      .prepare(
        `insert into runs (id, session_id, conversation_id, agent_id, trigger, initiating_principal,
           queue_ord, runtime, model_id, provider_connection_id, effort, permission_mode,
           root_run_id, status, queued_at, updated_at)
         values (?, ?, ?, ?, 'user', 'local-desktop', 1, 'native', 'prv_1:m', 'prv_1', 'medium',
           'ask', ?, 'running', 0, 0)`,
      )
      .run(runId, sessionId, conversationId, agentId, runId);
  });
  return { agentId, sessionId, runId };
}

/** A minimal agent, conversation and session row. */
export function seedSession(db: Db, ids: IdGenerator) {
  const agentId = ids.next('agt');
  const conversationId = ids.next('cnv');
  const sessionId = ids.next('ses');
  db.write((tx) => {
    tx.conn
      .prepare(
        `insert into agents (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue,
           output_dir, sort_key, created_at, updated_at)
         values (?, 'Ada', 'ada', 'Writer', 's', 'bean', 'fog', '/out', 1, 0, 0)`,
      )
      .run(agentId);
    tx.conn
      .prepare(
        `insert into conversations (id, kind, title, lead_agent_id, created_at, updated_at)
         values (?, 'dm', 'Ada', ?, 0, 0)`,
      )
      .run(conversationId, agentId);
    tx.conn
      .prepare(
        `insert into sessions (id, conversation_id, opened_reason, seed, created_at)
         values (?, ?, 'new', 'empty', 0)`,
      )
      .run(sessionId, conversationId);
  });
  return { agentId, conversationId, sessionId };
}

export function projectFixture({ db, ids }: { db: Db; ids: IdGenerator }) {
  const repo = ids.next('rep');
  const worktreeId = ids.next('wtr');
  db.write((tx) => {
    tx.conn
      .prepare(
        `insert into repos(id,path,name,owner,object_format,default_branch,created_at,updated_at)
     values(?,?,'project','local','sha256','main',0,0)`,
      )
      .run(repo, '/test/' + repo);
    tx.conn
      .prepare(
        `insert into worktrees(id,repo_id,name,path,branch,base_branch,origin_kind,is_primary,state,created_at,updated_at)
     values(?,?,'main',?,'main','main','primary',1,'ready',0,0)`,
      )
      .run(worktreeId, repo, '/test/' + repo);
  });
  return worktreeId;
}

/** Every write fails as on a full disk, until the answer is called. */
export function fullDisk(db: Db): () => void {
  const { write } = db;
  db.write = () => {
    throw new KodaError('storage.disk_full');
  };
  return () => {
    db.write = write;
  };
}
