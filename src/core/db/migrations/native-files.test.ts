import { afterEach, beforeEach, expect, it } from 'vitest';
import { migratedTestDb, seedToolRun, type MigratedTestDb } from '../testing';
let t: MigratedTestDb;
beforeEach(() => {
  t = migratedTestDb();
  const { runId, sessionId, agentId } = seedToolRun(t);
  const db = t.db.conn;
  db.prepare('update agent_storage_usage set recounted_at=25 where agent_id=?').run(agentId);
  db.prepare(
    "insert into steps(id,run_id,session_id,ord,kind,status,created_at) values('s',?,?,0,'tool','running',0)",
  ).run(runId, sessionId);
  db.prepare(
    `insert into tool_calls(step_id,run_id,session_id,agent_id,tool_name,args_json,args_digest,classes,view_kind,requested_at,status)
 values ('s',?,?,?,'dropbox__download','{}',?,'["read"]','read',0,'running')`,
  ).run(runId, sessionId, agentId, 'c'.repeat(64));
  db.exec(`insert into blobs(id,size_bytes,mime,created_at) values ('b',1,'application/octet-stream',0);
 insert into blob_refs values ('b','tool_result','s',0),('b','tool_result','other',0)`);
});
afterEach(() => t.close());
function attach() {
  t.db.conn.exec("insert into native_tool_files values ('s','b')");
}
function finish(status: string) {
  t.db.conn.prepare('update tool_calls set status=? where step_id=?').run(status, 's');
}
function files() {
  return t.db.conn.prepare('select step_id from native_tool_files').pluck().all();
}
function refs() {
  return t.db.conn
    .prepare("select owner_id from blob_refs where blob_id='b' order by owner_id")
    .pluck()
    .all();
}
it.each(['failed', 'denied', 'skipped', 'unknown', 'cancelled'])(
  'L02 AC 19: release private files on %s only for the affected call',
  (status) => {
    attach();
    finish(status);
    expect(files()).toEqual([]);
    expect(
      t.db.conn.prepare('select recounted_at from agent_storage_usage').pluck().get(),
    ).toBeNull();
    expect(refs()).toEqual(['other']);
    expect(attach).toThrow(/running call/);
  },
);
it('L02 AC 19: retain private files through completion until the producing step disappears', () => {
  attach();
  expect(attach).toThrow(/UNIQUE/);
  finish('done');
  expect(files()).toEqual(['s']);
  expect(refs()).toEqual(['other', 's']);
  expect(() => t.db.conn.exec("delete from blobs where id='b'")).toThrow(/FOREIGN KEY/);
  t.db.conn.exec("delete from steps where id='s'");
  expect(files()).toEqual([]);
  expect(
    t.db.conn.prepare('select recounted_at from agent_storage_usage').pluck().get(),
  ).toBeNull();
  expect(refs()).toEqual(['other']);
});
it.each(['image', 'file'])(
  'L02 AC 19: deleting the %s association keeps the other claim on the same bytes',
  (first) => {
    attach();
    t.db.conn.exec("insert into tool_result_images(step_id,ord,blob_id) values('s',0,'b')");
    finish('done');
    const image = "delete from tool_result_images where step_id='s'";
    const file = "delete from native_tool_files where step_id='s'";
    t.db.conn.exec(first === 'image' ? image : file);
    expect(refs()).toEqual(['other', 's']);
    t.db.conn.exec(first === 'image' ? file : image);
    expect(refs()).toEqual(['other']);
  },
);
it.each(['args_blob', 'result_blob'])(
  'L02 AC 19: preserve the same step reference if %s owns identical bytes',
  (column) => {
    attach();
    t.db.conn.exec('update tool_calls set ' + column + "='b' where step_id='s'");
    finish('failed');
    expect(files()).toEqual([]);
    expect(
      t.db.conn.prepare('select recounted_at from agent_storage_usage').pluck().get(),
    ).toBeNull();
    expect(refs()).toEqual(['other', 's']);
  },
);
