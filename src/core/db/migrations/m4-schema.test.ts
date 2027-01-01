import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, seedSession, seedToolRun, type MigratedTestDb } from '../testing';
import { runMigrations } from '../migrate';
import { MIGRATIONS, type Migration } from '.';

const older = MIGRATIONS.filter((m) => m.id < '20261222');
const additions = MIGRATIONS.filter((m) => m.id.startsWith('20261222'));
let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb({ migrations: older });
});
afterEach(() => t.close());

function upgrade(migrations: readonly Migration[] = [...older, ...additions]) {
  return runMigrations(t.db, {
    migrations,
    appVersion: 'test',
    clock: t.clock,
    logger: t.logger,
    backupDir: t.dir,
    dbFile: t.file,
  });
}

function exec(sql: string) {
  t.db.write((tx) => {
    tx.conn.exec(sql);
  });
}
function scalar(sql: string) {
  return t.db.conn.prepare(sql).pluck().get();
}

describe('M3 to M4 context data', () => {
  it('backs up, upgrades existing agents and sessions exactly once and marks unknown usage for recount', () => {
    const { agentId, sessionId } = seedSession(t.db, t.ids);
    const result = upgrade();
    expect(additions).toHaveLength(10);
    expect(result.applied).toEqual(additions.map((m) => m.id));
    expect(result.backupPath).toBeTruthy();
    expect(upgrade()).toMatchObject({ applied: [], backupPath: null });
    expect(
      t.db.conn.prepare('SELECT agent_id,recounted_at FROM agent_storage_usage').all(),
    ).toEqual([{ agent_id: agentId, recounted_at: null }]);
    expect(scalar('SELECT id FROM sessions')).toBe(sessionId);
    expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
    const tables = [
      'agent_storage_usage',
      'agent_imports',
      'blob_derivatives',
      'uploads_pending',
      'message_attachments',
      'artifacts',
      'artifact_versions',
      'artifact_untracked',
      'tool_result_images',
      'embedding_spaces',
      'memories',
      'memory_revisions',
      'skills',
      'skill_versions',
      'agent_disabled_skills',
      'skill_materializations',
      'skill_writes',
      'skill_external_edits',
      'sync_jobs',
      'knowledge_items',
      'knowledge_docs',
      'knowledge_chunks',
      'embedding_cache',
      'compactions',
      'context_prunes',
    ];
    for (const table of tables)
      expect(
        t.db.conn.prepare('SELECT strict FROM pragma_table_list WHERE name=?').pluck().get(table),
        table,
      ).toBe(1);
  });
  it('creates an empty per-agent eviction set on existing installations without recording a path', () => {
    const { agentId } = seedSession(t.db, t.ids);
    upgrade([...older, ...additions.filter((m) => m.id < '20261222000800')]);
    t.clock.advance(1000);
    expect(
      upgrade([...older, ...additions.filter((m) => m.id < '20261222000900')]).applied,
    ).toEqual(['20261222000800_artifact_untracked']);
    expect(scalar('select count(*) from artifact_untracked')).toBe(0);
    const insert = t.db.conn.prepare(
      'insert into artifact_untracked(agent_id,path_hash,fingerprint) values(?,?,?)',
    );
    const digest = 'a'.repeat(64);
    t.db.write(() => {
      expect(() => insert.run(agentId, '/home/test', digest)).toThrow();
      expect(() => insert.run(agentId, digest, 'X'.repeat(64))).toThrow();
      expect(() => insert.run('orphan', digest, digest)).toThrow();
      insert.run(agentId, digest, digest);
      expect(() => insert.run(agentId, digest, 'b'.repeat(64))).toThrow();
    });
    expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
  });
  it('binds result images to their calls and retains shared references until final release', () => {
    const { runId, sessionId, agentId } = seedToolRun(t);
    upgrade([...older, ...additions.filter((m) => m.id < '20261222000900')]);
    t.db.write(({ conn }) => {
      conn
        .prepare(
          "insert into steps(id,run_id,session_id,kind,status,ord,created_at) values('s',?,?,'tool','done',1,0)",
        )
        .run(runId, sessionId);
      conn.exec(`insert into blobs(id,size_bytes,mime,created_at) values ('b',8,'image/jpeg',0),('c',8,'image/jpeg',0);
        insert into blob_refs values ('b','tool_result','s',0),('b','tool_result','other',0),('c','tool_result','s',0)`);
      conn
        .prepare(
          `insert into tool_calls(step_id,run_id,session_id,agent_id,tool_name,args_json,args_digest,classes,status,view_kind,requested_at,result_blob)
       values ('s',?,?,?,'read_file','{}',printf('%064x',0),'[]','done','file',0,'c')`,
        )
        .run(runId, sessionId, agentId);
    });
    t.clock.advance(1000);
    expect(upgrade().applied).toEqual(['20261222000900_tool_result_images']);
    expect(scalar('select count(*) from tool_result_images')).toBe(0);
    const add = t.db.conn.prepare('insert into tool_result_images values (?,?,?)');
    t.db.write(() => {
      for (const ord of [-1, 5, 1.25]) expect(() => add.run('s', ord, 'b')).toThrow();
      expect(() => add.run('orphan', 0, 'b')).toThrow();
      expect(() => add.run('s', 0, 'missing')).toThrow();
      for (const ord of [0, 4]) add.run('s', ord, 'b');
      expect(() => add.run('s', 4, 'c')).toThrow();
      add.run('s', 2, 'c');
    });
    exec('delete from tool_result_images where ord <> 4');
    expect(scalar('select count(*) from blob_refs')).toBe(3);
    exec("delete from steps where id='s'");
    expect(scalar('select count(*) from tool_result_images')).toBe(0);
    expect(scalar("select count(*) from blob_refs where blob_id='b' and owner_id='s'")).toBe(0);
    expect(scalar("select count(*) from blob_refs where owner_id='other'")).toBe(1);
    expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
  });
  it('preserves pre-existing versions without granting access to a former root or host', () => {
    const { agentId } = seedSession(t.db, t.ids);
    upgrade([...older, ...additions.filter((m) => m.id < '20261222000700')]);
    t.db.write((tx) => {
      tx.conn
        .prepare(
          `INSERT INTO artifacts (id,agent_id,title,path,type,kind,source,extension,
        size_bytes,content_hash,mtime_ms,state_changed_at,created_at,updated_at)
        VALUES ('art_1',?,'note','/note','code','code','plain','txt',0,hex(zeroblob(32)),0,0,0,0)`,
        )
        .run(agentId);
      tx.conn
        .exec(`INSERT INTO artifact_versions(artifact_id,version,size_bytes,content_hash,author,created_at)
        VALUES ('art_1',1,0,hex(zeroblob(32)),'user',0)`);
    });
    t.clock.advance(1000);
    expect(upgrade().applied).toEqual(
      additions.filter((m) => m.id >= '20261222000700').map((m) => m.id),
    );
    expect(
      t.db.conn
        .prepare(
          `SELECT path,registered_root,registered_root_key,registered_proof,search_text,
      pending_version_until,host_id,mirror_session_id,version,remote_blob_id FROM artifacts
      JOIN artifact_versions ON artifacts.id=artifact_versions.artifact_id`,
        )
        .get(),
    ).toEqual({
      path: '/note',
      registered_root: null,
      registered_root_key: null,
      registered_proof: null,
      search_text: '',
      pending_version_until: null,
      host_id: null,
      mirror_session_id: null,
      version: 1,
      remote_blob_id: null,
    });
    expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
  });
  it('rolls back a failed migration without losing its predecessor or leaking partial FTS objects', () => {
    const target = additions.find((m) => m.id.endsWith('memory_init'));
    if (!target) throw new Error('missing memory migration');
    const before = additions.filter((m) => m.id < target.id);
    upgrade([...older, ...before]);
    expect(() =>
      upgrade([
        ...older,
        ...before,
        { ...target, sql: target.sql + 'SELECT bad_column FROM absent;' },
      ]),
    ).toThrow(expect.objectContaining({ code: 'db.migration_failed' }));
    expect(scalar("SELECT count(*) FROM sqlite_schema WHERE name LIKE 'memories%'")).toBe(0);
    expect(scalar('SELECT count(*) FROM artifacts')).toBe(0);
    // The retry happens on a subsequent boot. Its backup needs a fresh timestamp.
    t.clock.advance(1000);
    expect(upgrade().applied[0]).toBe(target.id);
  });
  it('isolates active and building embedding spaces, validating dimensions even without vec0', () => {
    upgrade();
    const insert = t.db.conn.prepare(`INSERT INTO embedding_spaces
     (id,kind,model,model_revision,dimensions,recall_floor,vector_only_floor,state,created_at)
     VALUES (?,'local','model','v',?,0.35,0.5,?,0)`);
    const create = (id: string, dim: number, state: string) =>
      t.db.write(() => {
        insert.run(id, dim, state);
      });
    create('one', 384, 'active');
    create('next', 384, 'building');
    expect(() => create('invalid', 3073, 'retired')).toThrow();
    expect(() => create('other', 384, 'active')).toThrow();
    expect(() => create('future', 384, 'building')).toThrow();
  });
  it('keeps one live memory per scope and maintains accent-insensitive FTS through edits and deletion', () => {
    upgrade();
    const insert = t.db.conn.prepare(`INSERT INTO memories
     (id,scope,kind,title,content,source,status,content_hash,created_at,updated_at)
     VALUES (?,'workspace',?,'São Paulo','café','user',?,lower(hex(zeroblob(32))),0,0)`);
    const add = (id: string, kind: string, status: string) =>
      t.db.write(() => {
        insert.run(id, kind, status);
      });
    expect(() => add('invalid', 'project', 'active')).toThrow();
    add('m', 'fact', 'active');
    expect(() => add('dup', 'fact', 'pending')).toThrow();
    add('past', 'fact', 'rejected');
    exec("DELETE FROM memories WHERE id='past'");
    const match = "SELECT count(*) FROM memories_fts WHERE memories_fts MATCH 'sao AND cafe'";
    expect(scalar(match)).toBe(1);
    exec("UPDATE memories SET content='chá'");
    expect(scalar(match)).toBe(0);
    expect(scalar("SELECT count(*) FROM memories_fts WHERE memories_fts MATCH 'cha'")).toBe(1);
    exec('DELETE FROM memories');
    expect(scalar("SELECT count(*) FROM memories_fts WHERE memories_fts MATCH 'cha'")).toBe(0);
  });
  it('preserves earlier templates without inventing trust, and keeps write limits after removing a skill', () => {
    upgrade([...older, ...additions.filter((m) => m.id < '20261222000600')]);
    expect(
      scalar(
        "SELECT count(*) FROM pragma_table_info('agent_template_skills') WHERE name='provenance'",
      ),
    ).toBe(0);
    exec(`INSERT INTO agent_templates(id,name,name_key,role,mascot_seed,mascot_shape,mascot_hue,instructions,saved_at)
    VALUES ('t','Old','old','role','seed','circle','fog','notes',1);
    INSERT INTO agent_template_skills(template_id,name,title,instructions) VALUES('t','s','Snapshot','notes');`);
    upgrade();
    expect(scalar('select provenance from agent_template_skills')).toBeNull();
    expect(() => exec("update agent_template_skills set provenance='not-json'")).toThrow();
    const write = "INSERT INTO skill_writes VALUES ('r','c','a',lower(hex(zeroblob(32))),'{}',10)";
    exec(write);
    expect(() => exec(write)).toThrow();
    expect(() => exec(write.replace("'c'", "'d'").replace("'{}'", "'bad'"))).toThrow();
    exec(`INSERT INTO skills(id,name,scope,source,created_at,updated_at) VALUES ('s','one','global','custom',1,1);
    INSERT INTO skill_external_edits(root,skill_id,dir,tree_hash,version,detected_at) VALUES ('root','s','dir',lower(hex(zeroblob(32))),1,2);
    DELETE FROM skills WHERE id='s';`);
    expect(scalar('select count(*) from skill_external_edits')).toBe(0);
    expect(scalar('select count(*) from skill_writes')).toBe(1);
    expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
  });
  it('publishes only the active skill version in the search index', () => {
    upgrade();
    exec(`INSERT INTO skills(id,name,scope,source,created_at,updated_at) VALUES ('s','slug','global','custom',1,1);
     INSERT INTO skill_versions(skill_id,version,title,description,instructions,author,created_at)
     VALUES ('s',1,'Alpha','Make a report','','user',1),('s',2,'Beta','Make a report','','user',2)`);
    const title = () => scalar('SELECT title FROM skills_fts');
    expect(title()).toBe('Alpha');
    exec('UPDATE skills SET current_version=2');
    expect(title()).toBe('Beta');
    exec("UPDATE skills SET state='deleted'");
    expect(title()).toBeUndefined();
    exec("UPDATE skills SET state='active'");
    expect(title()).toBe('Beta');
    exec('DELETE FROM skills');
    expect(title()).toBeUndefined();
  });
  it('ties indexed chunks to both their document and agent even after an item cascade', () => {
    upgrade();
    const { agentId } = seedSession(t.db, t.ids);
    t.db.write(({ conn }) => {
      conn
        .prepare(
          `INSERT INTO knowledge_items(id,agent_id,kind,origin,name,location,added_at,updated_at)
       VALUES ('i',?,'file','upload','report','upload:report',0,0)`,
        )
        .run(agentId);
      conn.exec(`INSERT INTO knowledge_docs(id,item_id,external_id,title,mime,size_bytes,content_hash,markdown_hash,status)
       VALUES (1,'i','report','report','text/plain',4,'hash','hash','indexed')`);
    });
    const add = (agent: string) =>
      t.db.write(({ conn }) => {
        conn
          .prepare(
            `INSERT INTO knowledge_chunks(doc_id,item_id,agent_id,ord,heading_path,text,tokens,chunk_hash)
       VALUES (1,'i',?,0,'Report','ação',2,'hash')`,
          )
          .run(agent);
      });
    expect(() => add('unrelated')).toThrow();
    add(agentId);
    const count = () =>
      scalar("SELECT count(*) FROM knowledge_chunks_fts WHERE knowledge_chunks_fts MATCH 'acao'");
    expect(count()).toBe(1);
    exec('DELETE FROM knowledge_items');
    expect(count()).toBe(0);
    expect(t.db.conn.pragma('foreign_key_check')).toEqual([]);
  });
  it('permits a retry after failure but only one applied boundary per session', () => {
    upgrade();
    const { sessionId } = seedSession(t.db, t.ids);
    const insert = (id: string, status: string) =>
      t.db.write(({ conn }) => {
        conn
          .prepare(
            `INSERT INTO compactions(id,session_id,trigger,strategy,status,boundary_seq,tokens_before,created_at)
       VALUES (?,?,'manual','summary',?,23,200,1)`,
          )
          .run(id, sessionId, status);
      });
    insert('failed', 'failed');
    insert('first', 'applied');
    expect(() => insert('second', 'applied')).toThrow();
    expect(() =>
      exec("INSERT INTO context_prunes VALUES ('other','attachment','ref','first',5)"),
    ).toThrow();
  });
  it('refuses a partial receipt, malformed expiry and negative byte counts', () => {
    upgrade();
    seedSession(t.db, t.ids);
    expect(() => exec('UPDATE agent_storage_usage SET cache_bytes=-1')).toThrow();
    expect(() =>
      exec(`INSERT INTO uploads_pending(id,principal,name,declared_size,received_bytes,created_at,expires_at)
     VALUES ('u','local-desktop','a',2,3,0,1)`),
    ).toThrow();
    expect(() =>
      exec(`INSERT INTO agent_imports(id,client_id,staging_dir,manifest,review,created_at,expires_at)
     VALUES ('i','caller','stage','{}','{}',2,1)`),
    ).toThrow();
  });
});
