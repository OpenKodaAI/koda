import { lstatSync, opendirSync, realpathSync, type Stats } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { setImmediate as yieldToLoop } from 'node:timers/promises';
import { parentPort, receiveMessageOnPort, workerData } from 'node:worker_threads';
import Database from 'better-sqlite3';
import * as z from 'zod';

// No Core singleton, extension loader, credentials or unvalidated SQL identifiers in this worker.
const agent = z.strictObject({
  agentId: z.string().regex(/^agt_[a-zA-Z0-9]{1,60}$/),
  outputDir: z.string().refine(isAbsolute),
});
const request = z.strictObject({
  dbFile: z.string().refine(isAbsolute),
  agents: z.array(agent).max(1000),
});
const BATCH = 500;

let stopping = false;
function checkRunning() {
  if (parentPort && receiveMessageOnPort(parentPort)?.message === 'stop') stopping = true;
  if (stopping) throw new Error('shutdown');
}

function exact(dir: string) {
  if (relative(dir, realpathSync.native(dir)) !== '') throw new Error('directory changed');
}

function inside(root: string, path: string) {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}

function checkDirectory(path: string, before: Stats) {
  exact(path);
  const after = lstatSync(path);
  if (before.dev !== after.dev || before.ino !== after.ino || before.mtimeMs !== after.mtimeMs)
    throw new Error('concurrent change');
}

/** The output walk includes present artifacts at their live size exactly once. A missing file
 * contributes nothing, but losing access to a directory must never publish a partial count. */
async function walk(root: string) {
  const top = lstatSync(root, { throwIfNoEntry: false });
  if (!top) return 0;
  if (!top.isDirectory()) throw new Error('unsafe root');
  let bytes = 0,
    visited = 0;
  const pending = [root];
  for (let path = pending.pop(); path; path = pending.pop()) {
    checkRunning();
    exact(path);
    const before = lstatSync(path);
    const directory = opendirSync(path);
    try {
      for (let item = directory.readSync(); item; item = directory.readSync()) {
        if (++visited % BATCH === 0) {
          await yieldToLoop();
          checkRunning();
        }
        const child = join(path, item.name);
        const stat = lstatSync(child, { throwIfNoEntry: false });
        if (stat?.isDirectory()) pending.push(child);
        else if (stat?.isFile()) bytes += stat.size;
      }
    } finally {
      directory.closeSync();
    }
    checkDirectory(path, before);
  }
  return bytes;
}

function ownership(db: Database.Database, agentId: string) {
  const sum = (sql: string) => db.prepare(sql).pluck().get(agentId) as number | null;
  const copies = sum(`select sum(b.size_bytes) from artifacts a
    join artifact_versions v on v.artifact_id=a.id join blobs b on b.id=v.blob_id
    where a.agent_id=? and a.host_id is null`);
  const native = sum(`select sum(b.size_bytes) from tool_calls c
    join native_tool_files f on f.step_id=c.step_id join blobs b on b.id=f.blob_id
    where c.agent_id=?`);
  const inbound = sum(`select sum(b.size_bytes) from conversations c
    join messages m on m.conversation_id=c.id join message_attachments ma on ma.message_id=m.id
    join blobs b on b.id=ma.blob_id
    where c.lead_agent_id=? and c.origin='bridge' and m.author_kind='user'`);
  const uploads = sum(`select sum(size_bytes) from blobs where id in (
    select blob_id from knowledge_items where agent_id=? and origin='upload')`);
  const chunks = sum(
    'select sum(length(cast(text as blob))) from knowledge_chunks where agent_id=?',
  );
  const memories = sum(`select sum(length(cast(title as blob))+length(cast(content as blob)))
    from memories where agent_id=? and scope='agent'`);
  const revisions = sum(`select sum(length(cast(r.title as blob))+length(cast(r.content as blob)))
    from memory_revisions r join memories m on m.id=r.memory_id where m.agent_id=? and m.scope='agent'`);
  return {
    artifacts: (copies ?? 0) + (inbound ?? 0) + (native ?? 0),
    memory: (memories ?? 0) + (revisions ?? 0),
    knowledge: (uploads ?? 0) + (chunks ?? 0),
  };
}

/** Ring files live in the tools directory. Only an owned job ID determines the filename,
 * never the stored output_path. The lifetime of a ring remains the tools module's. */
function rings(db: Database.Database, root: string, id: string) {
  const dir = join(root, 'jobs');
  if (!lstatSync(dir, { throwIfNoEntry: false })) return 0;
  exact(dir);
  let sum = 0;
  const rows = db
    .prepare(
      `select j.id from shell_jobs j join tool_calls t on t.step_id=j.step_id
    where t.agent_id=? and j.host_id is null`,
    )
    .pluck()
    .iterate(id);
  for (const row of rows) {
    checkRunning();
    if (typeof row !== 'string' || !/^shj_[0-9A-Za-z]{1,64}$/.test(row)) continue;
    const stat = lstatSync(join(dir, row + '.log'), { throwIfNoEntry: false });
    if (stat?.isFile()) sum += stat.size;
  }
  return sum;
}

async function measure(
  db: Database.Database,
  root: string,
  { agentId, outputDir }: z.infer<typeof agent>,
) {
  if (inside(outputDir, root) || inside(root, outputDir)) return null;
  const files = await walk(outputDir);
  const cache = await walk(join(root, 'cache', 'agents', agentId));
  const rows = db.transaction(() => ownership(db, agentId))();
  return { ...rows, artifacts: rows.artifacts + files, cache: cache + rings(db, root, agentId) };
}

async function run() {
  const { dbFile, agents } = request.parse(workerData);
  const root = realpathSync.native(dirname(dbFile));
  checkRunning();
  const db = new Database(dbFile, { readonly: true, fileMustExist: true });
  try {
    db.pragma('trusted_schema = OFF');
    const results = [];
    for (const item of agents) {
      checkRunning();
      try {
        results.push(await measure(db, root, item));
      } catch {
        results.push(null);
      }
    }
    return results;
  } finally {
    db.close();
  }
}

void run().then(
  (result) => parentPort?.postMessage(result),
  () => parentPort?.postMessage(null),
);
