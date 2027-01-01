import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../testing';

let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

const run = (sql: string, ...params: unknown[]) => t.db.conn.prepare(sql).run(...params);
const get = (sql: string, ...params: unknown[]) =>
  t.db.conn
    .prepare(sql)
    .pluck()
    .get(...params);

function agent(id: string, extra: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = {
    id,
    name: id,
    name_key: id,
    role: 'Writer',
    mascot_seed: 'seed',
    mascot_shape: 'circle',
    mascot_hue: 'coral',
    output_dir: '/tmp/out',
    sort_key: 1,
    created_at: 0,
    updated_at: 0,
    ...extra,
  };
  const cols = Object.keys(row);
  run(
    `insert into agents (${cols.join(', ')}) values (${cols.map((c) => `@${c}`).join(', ')})`,
    row,
  );
}

describe('20261214000000_kernel_m1', () => {
  it('keys idempotency results by (key, principal)', () => {
    const sql = `insert into idempotency_keys values (?, ?, 'p', 'h', '{}', 0)`;
    run(sql, 'k', 'local-desktop');
    run(sql, 'k', 'device:dev_1');
    expect(() => run(sql, 'k', 'local-desktop')).toThrow(/UNIQUE/);
  });

  it('allows one live job per dedup key and checks status and attempts', () => {
    const job = `insert into jobs (id, kind, status, run_at, dedup_key, created_at, updated_at, max_attempts)
                 values (?, 'blobs.gc', ?, 0, 'd', 0, 0, ?)`;
    run(job, 'job_1', 'queued', 5);
    expect(() => run(job, 'job_2', 'leased', 5)).toThrow(/UNIQUE/);
    run(job, 'job_3', 'done', 5);
    expect(() => run(job, 'job_4', 'paused', 5)).toThrow(/CHECK/);
    expect(() => run(job, 'job_5', 'done', 21)).toThrow(/CHECK/);
    expect(get(`select payload from jobs where id = 'job_1'`)).toBe('{}');
  });

  it('adds a nullable events.origin', () => {
    run(`insert into events (id, name, at, principal) values ('evt_1', 'x.y', 0, 'core')`);
    expect(get(`select origin from events where id = 'evt_1'`)).toBeNull();
  });
});

describe('20261214000100_db_blobs', () => {
  it('derives zero_ref_since from blob_refs and restricts deleting a referenced blob', () => {
    run(
      `insert into blobs (id, size_bytes, mime, created_at) values ('blb_a', 1, 'text/plain', 0)`,
    );
    run(`insert into blob_refs values ('blb_a', 'upload', 'upl_1', 0)`);
    run(`insert into blob_refs values ('blb_a', 'upload', 'upl_2', 0)`);
    expect(() => run(`delete from blobs where id = 'blb_a'`)).toThrow(/FOREIGN KEY/);
    run(`delete from blob_refs where owner_id = 'upl_1'`);
    expect(get(`select zero_ref_since from blobs`)).toBeNull();
    run(`delete from blob_refs where owner_id = 'upl_2'`);
    expect(get(`select zero_ref_since from blobs`)).toEqual(expect.any(Number));
    run(`insert into blob_refs values ('blb_a', 'avatar', 'usr_local', 0)`);
    expect(get(`select zero_ref_since from blobs`)).toBeNull();
    expect(() => run(`update blobs set status = 'gone'`)).toThrow(/CHECK/);
    expect(() => run(`insert into blob_refs values ('blb_x', 'upload', 'u', 0)`)).toThrow(
      /FOREIGN KEY/,
    );
  });
});

describe('20261214000200_secrets_init', () => {
  const key = `insert into vault_keys (id, status, wrap_method, wrapped_key, check_value, created_at)
               values (?, ?, 'passphrase-scrypt', x'00', x'00', 0)`;

  it('allows exactly one active vault key, and secrets must name an existing key', () => {
    run(key, 'vk_1', 'active');
    expect(() => run(key, 'vk_2', 'active')).toThrow(/UNIQUE/);
    run(key, 'vk_3', 'retired');
    const secret = `insert into secrets (id, kind, label, key_id, nonce, ciphertext, created_at, updated_at)
                    values ('sec_1', ?, 'k', ?, x'00', x'00', 0, 0)`;
    expect(() => run(secret, 'api-key', 'vk_missing')).toThrow(/FOREIGN KEY/);
    expect(() => run(secret, 'banana', 'vk_1')).toThrow(/CHECK/);
    run(secret, 'api-key', 'vk_1');
    expect(get(`select status || ':' || rev from secrets`)).toBe('ok:1');
  });

  it('seeds the three default media hosts, each limited to a path prefix (L03 §2)', () => {
    expect(
      t.db.conn
        .prepare('select host, source, path_prefix from media_allowlist order by host')
        .all(),
    ).toEqual([
      { host: 'avatars.githubusercontent.com', source: 'default', path_prefix: '/u/' },
      { host: 'gitlab.com', source: 'default', path_prefix: '/uploads/-/system/user/avatar/' },
      { host: 'secure.gravatar.com', source: 'default', path_prefix: '/avatar/' },
    ]);
    expect(() =>
      run(`insert into media_allowlist values ('img.example', 'user', '/x/', 0)`),
    ).toThrow(/CHECK/);
    run(`insert into media_allowlist values ('img.example', 'user', null, 0)`);
  });

  it('writes trusted folders unsigned until M3 and checks secure form states', () => {
    run(
      `insert into trusted_folders (path, granted_at, granted_by) values ('/p', 0, 'local-desktop')`,
    );
    expect(get(`select mac from trusted_folders`)).toBe('unsigned');
    const form = `insert into secure_forms (id, origin, purpose_key, fields, state, expires_at, created_at)
                  values (?, 'ui', 'k', '[]', ?, 0, 0)`;
    run(form, 'sfm_1', 'pending');
    expect(() => run(form, 'sfm_2', 'answered')).toThrow(/CHECK/);
  });
});

describe('20261214000300_settings_profile', () => {
  it('holds only the usr_local row', () => {
    run(`insert into profile (name, created_at, updated_at) values ('Ada', 0, 0)`);
    expect(get(`select id from profile`)).toBe('usr_local');
    expect(() =>
      run(`insert into profile (id, name, created_at, updated_at) values ('usr_2', 'B', 0, 0)`),
    ).toThrow(/CHECK/);
  });
});

describe('20261214000400_agents_init', () => {
  it('rejects values outside the CHECK lists', () => {
    expect(() => agent('agt_bad', { mascot_hue: 'teal' })).toThrow(/CHECK/);
    expect(() => agent('agt_bad', { perm_mode: 'yolo' })).toThrow(/CHECK/);
    expect(() => agent('agt_bad', { state: 'gone' })).toThrow(/CHECK/);
  });

  it('defaults the covered columns to their narrowest values, perm_mac unsigned', () => {
    agent('agt_1');
    expect(
      t.db.conn
        .prepare(
          `select perm_mode, perm_send, perm_audience, perm_mac, external_memory, external_runtime_acks,
                  storage_limit_bytes, state, rev from agents`,
        )
        .get(),
    ).toEqual({
      perm_mode: 'ask',
      perm_send: 0,
      perm_audience: 'only-me',
      perm_mac: 'unsigned',
      external_memory: 'off',
      external_runtime_acks: '[]',
      storage_limit_bytes: 5368709120,
      state: 'active',
      rev: 1,
    });
    expect(() => agent('agt_2', { task_limit: 9 })).toThrow(/CHECK/);
  });

  it('keeps name_key unique among rows that are not being deleted', () => {
    agent('agt_1', { name_key: 'ada' });
    expect(() => agent('agt_2', { name_key: 'ada' })).toThrow(/UNIQUE/);
    run(`update agents set state = 'deleting' where id = 'agt_1'`);
    agent('agt_2', { name_key: 'ada' });
  });

  it('cascades agent deletion to its child rows', () => {
    agent('agt_1');
    run(`insert into agent_instruction_versions values ('agt_1', 1, 'text', 'user', 0)`);
    run(`insert into agent_extra_dirs values ('agt_1', '/d', 'read', 0)`);
    run(
      `insert into agent_activity (id, agent_id, at, kind, key) values ('evt_1', 'agt_1', 0, 'tool', 'k')`,
    );
    run(`insert into onboarding_created_agents values ('run', 'writer', 'agt_1')`);
    run(`delete from agents where id = 'agt_1'`);
    for (const table of [
      'agent_instruction_versions',
      'agent_extra_dirs',
      'agent_activity',
      'onboarding_created_agents',
    ]) {
      expect(get(`select count(*) from ${table}`), table).toBe(0);
    }
  });
});

describe('20261214000500_engine_conversations', () => {
  const conv = `insert into conversations (id, kind, title, lead_agent_id, parent_conversation_id, auto_compact, created_at, updated_at)
                values (?, 'dm', 't', ?, ?, ?, 0, 0)`;

  it('sets lead and parent to null when they are deleted', () => {
    agent('agt_1');
    run(conv, 'cnv_1', 'agt_1', null, 'inherit');
    run(conv, 'cnv_2', 'agt_1', 'cnv_1', '0.75');
    run(`delete from agents where id = 'agt_1'`);
    run(`delete from conversations where id = 'cnv_1'`);
    expect(
      t.db.conn.prepare('select lead_agent_id, parent_conversation_id from conversations').get(),
    ).toEqual({
      lead_agent_id: null,
      parent_conversation_id: null,
    });
  });

  it('starts every conversation at rev 1 (L02 §2.1)', () => {
    run(conv, 'cnv_1', null, null, 'inherit');
    expect(get(`select rev from conversations where id = 'cnv_1'`)).toBe(1);
    expect(() => run(`update conversations set rev = null`)).toThrow(/NOT NULL/);
  });

  it('accepts auto_compact keywords and fractions 0.50–0.95 only', () => {
    for (const [i, ok] of ['inherit', 'auto', 'off', '0.50', '0.95'].entries())
      run(conv, `cnv_ok${i}`, null, null, ok);
    for (const [i, bad] of ['0.49', '0.96', '1', 'on', '0.5'].entries())
      expect(() => run(conv, `cnv_bad${i}`, null, null, bad), bad).toThrow(/CHECK/);
  });
});

describe('20261214000600_search_init', () => {
  const doc = `insert into search_docs (kind, entity_id, title, body, keywords, updated_at) values (?, ?, ?, ?, '', 0)`;
  const hits = (table: string, q: string) =>
    t.db.conn
      .prepare(`select rowid from ${table} where ${table} match ? order by rowid`)
      .pluck()
      .all(q);

  it('keeps search_fts and search_titles_tri in step with search_docs', () => {
    run(doc, 'agent', 'agt_1', 'Ação rápida', 'Planeja lançamentos');
    run(doc, 'agent', 'agt_2', 'Writer', 'drafts posts');
    expect(() => run(doc, 'agent', 'agt_1', 'dup', '')).toThrow(/UNIQUE/);
    expect(hits('search_fts', 'acao')).toEqual([1]);
    expect(hits('search_fts', 'lan*')).toEqual([1]);
    expect(hits('search_titles_tri', 'rit')).toEqual([2]);
    run(`update search_docs set title = 'Reviewer', body = 'reviews' where entity_id = 'agt_2'`);
    expect(hits('search_fts', 'drafts')).toEqual([]);
    expect(hits('search_titles_tri', 'rit')).toEqual([]);
    expect(hits('search_titles_tri', 'view')).toEqual([2]);
    run(`delete from search_docs where entity_id = 'agt_1'`);
    expect(hits('search_fts', 'acao')).toEqual([]);
    t.db.conn.exec(`insert into search_fts (search_fts) values ('integrity-check')`);
  });
});

describe('20261214000700_inbox_init', () => {
  const item = `insert into inbox_items (id, kind, title_key, href, event_seq, at, created_at, coalesce_key, read_at, agent_id)
                values (?, 'notice', 'k', '/', 1, 0, 0, ?, ?, ?)`;

  it('coalesces only unread, unsnoozed items and nulls a deleted agent', () => {
    agent('agt_1');
    run(item, 'inb_1', 'c', null, 'agt_1');
    expect(() => run(item, 'inb_2', 'c', null, null)).toThrow(/UNIQUE/);
    run(item, 'inb_3', 'c', 5, null);
    run(`delete from agents where id = 'agt_1'`);
    expect(get(`select agent_id from inbox_items where id = 'inb_1'`)).toBeNull();
    expect(
      get(`select title_params || body_params || count from inbox_items where id = 'inb_1'`),
    ).toBe('{}{}1');
  });
});
