import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEventStore, type WriteTx } from '../db';
import { migratedTestDb, seedSession, seedToolRun, type MigratedTestDb } from '../db/testing';
import { createDomainBus } from '../kernel';
import { tempDir } from '../kernel/testing';
import { createAgentQuota } from './agent-quota';
import { measureStorage } from './measure-storage';

let t: MigratedTestDb;
let out: ReturnType<typeof tempDir>;
let owner: ReturnType<typeof seedSession>;
let quota: ReturnType<typeof createAgentQuota>;

beforeEach(() => {
  t = migratedTestDb();
  out = tempDir();
  owner = seedSession(t.db, t.ids);
  quota = createAgentQuota({
    ...t,
    events: createEventStore(t),
    domainBus: createDomainBus(),
    workspaceLimit: () => null,
    workspaceBytes: () => 0,
    disk: { assertWritable() {} },
  });
  t.db.write((tx) =>
    quota.measured(tx, owner.agentId, { artifacts: 0, knowledge: 0, memory: 0, cache: 0 }),
  );
});
afterEach(() => {
  t.close();
  out.cleanup();
});

function blob(tx: WriteTx, id: string, size: number) {
  const key = 'blb_' + id.repeat(64);
  tx.conn
    .prepare(
      "insert into blobs(id,size_bytes,mime,created_at) values(?,?,'application/octet-stream',0)",
    )
    .run(key, size);
  return key;
}

function artifacts(tx: WriteTx) {
  const path = join(out.path, 'live.md');
  writeFileSync(path, 'now');
  writeFileSync(join(out.path, '.other'), 'four');
  const id = t.ids.next('art');
  const hash = 'a'.repeat(64);
  tx.conn
    .prepare(
      `insert into artifacts(id,agent_id,title,path,type,kind,source,extension,size_bytes,
    content_hash,mtime_ms,state_changed_at,created_at,updated_at)
    values(?,?,'Live',?,'markdown','document','plain','md',20,?,0,0,0,0)`,
    )
    .run(id, owner.agentId, path, hash);
  const version = tx.conn
    .prepare(`insert into artifact_versions(artifact_id,version,blob_id,size_bytes,
     content_hash,author,created_at) values(?,?,?,?,?,'agent',0)`);
  version.run(id, 1, blob(tx, '1', 5), 5, hash);
  version.run(id, 2, null, 20, hash);
  quota.applyDelta(tx, owner.agentId, { artifacts: 3 + 4 + 5 });
}

function knowledge(tx: WriteTx, otherAgent: string) {
  const item = tx.conn.prepare(`insert into knowledge_items(id,agent_id,kind,origin,
    name,location,blob_id,added_at,updated_at) values(?,?,'file','upload','a','a',?,0,0)`);
  const source = blob(tx, '2', 10);
  const id = t.ids.next('kno');
  item.run(id, owner.agentId, source);
  item.run(t.ids.next('kno'), owner.agentId, source);
  item.run(t.ids.next('kno'), otherAgent, source);
  const doc = tx.conn
    .prepare(
      `insert into knowledge_docs(item_id,external_id,title,mime,size_bytes,content_hash,markdown_hash,status)
    values(?,'x','X','text/plain',10,'a','b','indexed')`,
    )
    .run(id).lastInsertRowid;
  tx.conn
    .prepare(
      `insert into knowledge_chunks(doc_id,item_id,agent_id,ord,heading_path,text,tokens,chunk_hash)
    values(?,?,?,0,'heading','á文',2,'h')`,
    )
    .run(doc, id, owner.agentId);
  quota.applyDelta(tx, owner.agentId, { knowledge: 10 + 5 });
}

function memories(tx: WriteTx) {
  const add = tx.conn
    .prepare(`insert into memories(id,scope,agent_id,kind,title,content,source,content_hash,created_at,updated_at)
    values(?,?,?,'fact','π','café','user',?,0,0)`);
  const id = t.ids.next('mem');
  add.run(id, 'agent', owner.agentId, 'b'.repeat(64));
  add.run(t.ids.next('mem'), 'workspace', null, 'a'.repeat(64));
  tx.conn
    .prepare(
      `insert into memory_revisions(memory_id,rev,title,content,kind,changed_by,at)
    values(?,1,'A','日','fact','user',0)`,
    )
    .run(id);
  quota.applyDelta(tx, owner.agentId, { memory: 2 + 5 + 1 + 3 });
}

function bridge(tx: WriteTx) {
  const { agentId, sessionId, conversationId } = owner;
  tx.conn.prepare("update conversations set origin='bridge' where id=?").run(conversationId);
  const msg = tx.conn
    .prepare(`insert into messages(id,conversation_id,session_id,ord,author_kind,status,blocks,
    first_seq,last_seq,created_at,updated_at) values(?,?,?,?,?,'complete','[]',1,1,0,0)`);
  const inbound = t.ids.next('msg'),
    outbound = t.ids.next('msg');
  msg.run(inbound, conversationId, sessionId, 0, 'user');
  msg.run(outbound, conversationId, sessionId, 1, 'system');
  const put = tx.conn
    .prepare(`insert into message_attachments(message_id,ord,blob_id,name,mime,size_bytes)
    values(?,?,?,'file','text/plain',?)`);
  const id = blob(tx, '3', 7);
  put.run(inbound, 0, id, 7);
  put.run(inbound, 1, id, 7);
  put.run(outbound, 0, id, 7);
  quota.applyDelta(tx, agentId, { artifacts: 14 });
}

async function scan() {
  const [measured] = await measureStorage(t.file, [
    { agentId: owner.agentId, outputDir: out.path },
  ]);
  return measured;
}

describe('read-only recount worker', () => {
  it('L10 AC 14: charges only local version copies even after fetching a host blob', async () => {
    t.db.write((tx) => {
      artifacts(tx);
      tx.conn
        .prepare(
          "update artifacts set path='remote/host/art',host_id='host',mirror_session_id=? where agent_id=?",
        )
        .run(owner.sessionId, owner.agentId);
    });
    expect(await scan()).toMatchObject({ artifacts: 7 });
  });
  it('L10 AC 14: owner deltas equal live files, copies, knowledge, memory and two bridge attachments through deletion', async () => {
    const other = seedToolRun(t);
    const cache = join(t.dir, 'cache', 'agents', owner.agentId);
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, 'preview'), 'view');
    t.db.write((tx) => {
      artifacts(tx);
      knowledge(tx, other.agentId);
      memories(tx);
      bridge(tx);
      quota.applyDelta(tx, owner.agentId, { cache: 4 });
    });
    const expected = { artifacts: 26, knowledge: 15, memory: 11, cache: 4 };
    expect(quota.read(owner.agentId)).toMatchObject(expected);
    expect(await scan()).toEqual(expected);
    t.db.write((tx) => {
      tx.conn.prepare('delete from conversations where id=?').run(owner.conversationId);
      quota.applyDelta(tx, owner.agentId, { artifacts: -14 });
    });
    expect(await scan()).toEqual({ ...expected, artifacts: 12 });
    expect(quota.read(owner.agentId)).toMatchObject({ ...expected, artifacts: 12 });
    expect(
      await measureStorage(t.file, [
        { agentId: other.agentId, outputDir: join(out.path, 'missing') },
      ]),
    ).toEqual([{ artifacts: 0, knowledge: 10, memory: 0, cache: 0 }]);
  });

  it('never follows a linked subtree or reports an unreadable root as zero', async () => {
    const link = join(out.path, 'linked');
    symlinkSync(t.dir, link, 'junction');
    expect(await scan()).toMatchObject({ artifacts: 0 });
    const results = await measureStorage(t.file, [{ agentId: owner.agentId, outputDir: link }]);
    expect(results).toEqual([null]);
  });

  it('counts actual local shell rings by owned job ID and ignores a forged output path', async () => {
    const { runId, sessionId, agentId } = seedToolRun(t);
    const stepId = t.ids.next('stp');
    const jobId = t.ids.next('shj');
    const logs = join(t.dir, 'jobs');
    mkdirSync(logs, { recursive: true });
    writeFileSync(join(logs, jobId + '.log'), 'real');
    writeFileSync(join(logs, 'other.log'), 'other');
    t.db.write(({ conn }) => {
      conn
        .prepare(
          `insert into steps(id,run_id,session_id,ord,kind,status,created_at)
        values(?,?,?,1,'tool','done',0)`,
        )
        .run(stepId, runId, sessionId);
      conn
        .prepare(
          `insert into tool_calls(step_id,run_id,session_id,agent_id,tool_name,args_json,
        args_digest,classes,view_kind,requested_at)
        values(?,?,?,?,'shell','{}',?,'[]','log',0)`,
        )
        .run(stepId, runId, sessionId, agentId, 'a'.repeat(64));
      conn
        .prepare(
          `insert into shell_jobs(id,session_id,step_id,command,cwd,started_at,expires_at,output_path,output_bytes)
        values(?,?,?,'fixture','.',0,1,?,999)`,
        )
        .run(jobId, sessionId, stepId, join(logs, 'other.log'));
    });
    const results = await measureStorage(t.file, [
      { agentId, outputDir: out.path },
      { agentId: owner.agentId, outputDir: out.path },
    ]);
    expect(results).toMatchObject([{ cache: 4 }, { cache: 0 }]);
  });

  it('drains the native worker even if shutdown races SQLite initialization', async () => {
    const terminate = vi.spyOn(Worker.prototype, 'terminate');
    try {
      const controller = new AbortController();
      const pending = measureStorage(
        t.file,
        [{ agentId: owner.agentId, outputDir: out.path }],
        controller.signal,
      );
      controller.abort();
      await expect(pending).rejects.toMatchObject({ code: 'rpc.cancelled' });
      expect(terminate).not.toHaveBeenCalled();
    } finally {
      terminate.mockRestore();
    }
  });

  it('checks the worker boundary before reading a single path', async () => {
    await expect(
      measureStorage(t.file, [{ agentId: '../../bad', outputDir: out.path }]),
    ).rejects.toMatchObject({ code: 'storage.dir_unavailable' });
  });
});
