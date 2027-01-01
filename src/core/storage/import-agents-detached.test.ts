import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { migratedTestDb, seedSession, type MigratedTestDb } from '../db/testing';
import { buildExportDb, runExport } from './export';
import { createWholeFile } from './whole-file';
import { clearAgentReviews } from '../agents';
import { clearMediaCheckpoints } from '../knowledge';
import { clearSkillReviews } from '../skills';
import { sanitizeUploads } from '../uploads';
import { temporaryContentSanitizer } from './import-agents-hygiene';
import { sealNext } from './seal';
import { blobPath, storageLayout } from './layout';
import { readZipDirectory } from './zip-read';

const clean = temporaryContentSanitizer({
  clearAgentReviews,
  clearSkillReviews,
  sanitizeUploads,
  clearMediaCheckpoints,
});

let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
});
afterEach(() => t.close());

function seed() {
  const { agentId, sessionId, conversationId } = seedSession(t.db, t.ids);
  const conn = t.db.conn;
  const message = t.ids.next('msg'),
    blob = 'blb_' + 'b'.repeat(64);
  conn
    .prepare(
      `insert into messages(id,session_id,conversation_id,ord,author_kind,status,blocks,first_seq,last_seq,created_at,updated_at)
 values(?,?,?,1,'user','complete','[]',1,1,0,0)`,
    )
    .run(message, sessionId, conversationId);
  conn
    .prepare("insert into blobs(id,size_bytes,mime,created_at)values(?,1,'audio/wav',0)")
    .run(blob);
  for (const [kind, id] of [
    ['skill_file', 'review:' + t.ids.next('imp') + ':manifest:client'],
    ['upload', 'upl'],
    ['export', 'agent-import:owner'],
    ['attachment', message + ':0'],
  ]) {
    conn
      .prepare('insert into blob_refs(blob_id,owner_kind,owner_id,created_at)values(?,?,?,0)')
      .run(blob, kind, id);
  }
  conn
    .prepare(
      `insert into uploads_pending(id,principal,name,declared_size,received_bytes,blob_id,expires_at,created_at)
 values('upl','local-desktop','a',1,1,?,99,0)`,
    )
    .run(blob);
  conn
    .prepare(
      `insert into message_attachments(message_id,ord,blob_id,name,mime,size_bytes,flags)
 values(?,0,?,'a','audio/wav',1,'{"transcribeWith":"foreign","waveform":[1]}')`,
    )
    .run(message, blob);
  for (const state of ['staged', 'committed']) {
    conn
      .prepare(
        `insert into agent_imports(id,client_id,staging_dir,manifest,review,state,created_at,expires_at)
      values (?,'client','private',?,'{"source":"private"}',?,0,99)`,
      )
      .run(
        t.ids.next('imp'),
        JSON.stringify({
          agentId,
          routines: [{ name: 'Routine', instruction: 'Trigger', enabled: true }],
        }),
        state,
      );
  }
  return { agentId };
}
function media(agentId: string) {
  const id = t.ids.next('kno');
  t.db.conn
    .prepare(
      `insert into knowledge_items(id,agent_id,kind,origin,name,location,status,added_at,updated_at)
    values(?,?,'file','upload','a','a','indexing',0,0)`,
    )
    .run(id, agentId);
  t.db.conn
    .prepare(
      `insert into sync_jobs(id,kind,target_id,state,next_due_at)values(?,'knowledge',?,'running',1)`,
    )
    .run('knowledge:' + id, id);
  const prefix = 'knowledge-media:' + id + ':';
  const insert = t.db.conn.prepare('insert into kernel_meta(key,value,updated_at) values(?,?,0)');
  insert.run(prefix + 'd'.repeat(64), JSON.stringify('Temporary transcript'));
  insert.run(prefix + 'pending', JSON.stringify('b'.repeat(64)));
  return (copy: Database.Database, job: object | undefined) => {
    const count = (db: Database.Database) =>
      db
        .prepare("select count(*) from kernel_meta where key glob 'knowledge-media:*'")
        .pluck()
        .get();
    expect(count(copy)).toBe(0);
    expect(count(t.db.conn)).toBe(2);
    const item = (db: Database.Database) =>
      db
        .prepare(
          'select status,paused_reason,estimated_cost_micro,warning_codes from knowledge_items where id=?',
        )
        .get(id);
    expect(item(copy)).toEqual({
      status: 'paused',
      paused_reason: 'confirm',
      estimated_cost_micro: null,
      warning_codes: '["agents.indexing.mediaInterrupted"]',
    });
    expect(item(t.db.conn)).toMatchObject({ status: 'indexing' });
    expect(
      copy.prepare('select state,next_due_at from sync_jobs where target_id=?').get(id),
    ).toEqual(job);
  };
}

it('removes temporary reviews, upload receipts and transcription choices from exports without touching the original', async () => {
  const { agentId } = seed();
  const checkMedia = media(agentId);
  const dir = join(t.dir, 'copy');
  mkdirSync(dir);
  const file = await buildExportDb(createWholeFile(t.db, undefined), dir, [], clean);
  const conn = new Database(file, { readonly: true });
  try {
    checkMedia(conn, { state: 'idle', next_due_at: null });
    expect(conn.prepare('select owner_kind from blob_refs').pluck().all()).toEqual(['attachment']);
    expect(conn.prepare('select count(*) from uploads_pending').pluck().get()).toBe(0);
    expect(conn.prepare('select flags from message_attachments').pluck().get()).toBe(
      '{"waveform":[1]}',
    );
    expect(
      conn.prepare('select state,review,client_id,staging_dir,manifest from agent_imports').all(),
    ).toEqual([
      {
        state: 'committed',
        review: '{}',
        client_id: '',
        staging_dir: '',
        manifest: JSON.stringify({
          agentId,
          routines: [
            { name: 'Routine', instruction: 'Trigger', enabled: false, pausedReason: 'import' },
          ],
        }),
      },
    ]);
    expect(t.db.conn.prepare('select count(*) from blob_refs').pluck().get()).toBe(4);
    expect(t.db.conn.prepare('select count(*) from uploads_pending').pluck().get()).toBe(1);
    expect(t.db.conn.prepare('select flags from message_attachments').pluck().get()).toContain(
      'transcribeWith',
    );
  } finally {
    conn.close();
  }
});

it.each(['import', 'restore'] as const)(
  'sanitizes transient owners on a detached %s copy before boot',
  (source) => {
    const checkMedia = media(seed().agentId);
    const layout = storageLayout(t.dir);
    t.db.conn.prepare('vacuum into ?').run(layout.next);
    sealNext(layout, t, { source, instanceId: t.ids.ulid(), sanitizers: [clean] });
    const conn = new Database(layout.next, { readonly: true });
    try {
      // Sealing drops what a status bar showed of the other database (L02 §4.4 step 4).
      checkMedia(conn, undefined);
      expect(conn.prepare('select owner_kind from blob_refs').pluck().all()).toEqual([
        'attachment',
      ]);
      expect(conn.prepare('select count(*) from uploads_pending').pluck().get()).toBe(0);
      expect(conn.prepare('select flags from message_attachments').pluck().get()).toBe(
        '{"waveform":[1]}',
      );
      expect(conn.prepare('select state from agent_imports').pluck().all()).toEqual(['committed']);
    } finally {
      conn.close();
    }
  },
);

it('keeps the media warning and original owner through repeated cleanup of the detached copy', () => {
  const check = media(seed().agentId);
  const file = join(t.dir, 'copied.db');
  t.db.conn.prepare('vacuum into ?').run(file);
  const copy = new Database(file);
  try {
    for (let i = 0; i < 2; i++) {
      expect(clean.sanitize(copy)).toEqual([]);
      check(copy, { state: 'idle', next_due_at: null });
    }
  } finally {
    copy.close();
  }
});

it('does not access tables introduced after an older archive head', () => {
  const conn = new Database(':memory:');
  try {
    expect(clean.sanitize(conn)).toEqual([]);
    conn.exec(`create table kernel_meta(key text primary key);
       insert into kernel_meta values ('knowledge-media:stale:pending'),('instance.id');`);
    expect(clean.sanitize(conn)).toEqual([]);
    expect(conn.prepare('select key from kernel_meta').pluck().all()).toEqual(['instance.id']);
  } finally {
    conn.close();
  }
});

function zipBlob(label: string, owner: string, key: string) {
  const hex = createHash('sha256').update(label).digest('hex');
  const path = blobPath(storageLayout(t.dir), hex);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, label);
  const id = 'blb_' + hex;
  t.db.conn
    .prepare(
      "insert into blobs(id,size_bytes,mime,created_at) values(?,?,'application/octet-stream',0)",
    )
    .run(id, label.length);
  t.db.conn
    .prepare('insert into blob_refs(blob_id,owner_kind,owner_id,created_at)values(?,?,?,0)')
    .run(id, owner, key);
  return id;
}

function derivative(source: string, kind: string, params: string) {
  const id = zipBlob(params, 'derivative', source + ':' + kind + ':' + params);
  t.db.conn
    .prepare('insert into blob_derivatives(source_blob_id,kind,params,blob_id) values(?,?,?,?)')
    .run(source, kind, params, id);
  return id;
}

it('keeps live and future owner bytes but omits orphan derivatives and private siblings of removed pages with identical HTML', async () => {
  const { agentId } = seed();
  const source = zipBlob('common html', 'future_kind', 'published');
  const pending = zipBlob('pending file', 'upload', 'upl-2');
  const thumbnail = derivative(pending, 'thumbnail', 'small');
  const orphan = zipBlob('orphan', 'skill_file', 'review:old:manifest:local');
  const existing = t.ids.next('art');
  const gone = t.ids.next('art');
  for (const id of [existing, gone]) {
    t.db.conn
      .prepare(
        `insert into artifacts(id,agent_id,title,path,type,kind,source,extension,size_bytes,content_hash,mtime_ms,state_changed_at,created_at,updated_at,state)
     values(?,?,'Page',?,'page','page','plain','html',11,?,0,0,0,0,?)`,
      )
      .run(id, agentId, id, source.slice(4), id === gone ? 'deleted' : 'present');
    t.db.conn
      .prepare(
        `insert into artifact_versions(artifact_id,version,blob_id,size_bytes,content_hash,author,created_at)values(?,1,?,11,?,'user',0)`,
      )
      .run(id, source, source.slice(4));
    t.db.conn
      .prepare("insert into blob_refs values(?,'artifact_version',?,0)")
      .run(source, id + ':1');
  }
  const visible = derivative(source, 'page-inline', existing + ':1');
  const hidden = derivative(source, 'page-inline', gone + ':1');
  const dest = join(t.dir, '..', 'export-' + t.ids.ulid() + '.zip');
  try {
    await runExport(
      {
        ...t,
        wholeFile: createWholeFile(t.db, undefined),
        layout: storageLayout(t.dir),
        appVersion: 'test',
        schemaHead: () => 'test',
        extraExcludedTables: () => [],
        workspaceFolder: async () => t.dir,
        temporary: clean,
        blobs: { verify: () => Promise.resolve('ok') },
      },
      { dest, includeWorkspaceFiles: false },
      { setProgress() {} },
    );
    const names = readZipDirectory(dest).map((row) => row.name.split('/').at(-1));
    for (const id of [source, visible]) expect(names).toContain(id.slice(4));
    for (const id of [hidden, orphan, pending, thumbnail]) expect(names).not.toContain(id.slice(4));
    expect(t.db.conn.prepare('select count(*) from blob_derivatives').pluck().get()).toBe(3);
  } finally {
    rmSync(dest, { force: true });
  }
});
