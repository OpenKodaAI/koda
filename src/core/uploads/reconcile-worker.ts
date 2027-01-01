import { once } from 'node:events';
import {
  parentPort,
  receiveMessageOnPort,
  workerData,
  type MessagePort,
} from 'node:worker_threads';
import Database from 'better-sqlite3';
import { resolvers } from './owner-queries.ts';

const LIMIT = 500;

function goOn(answer: unknown) {
  if (answer === 'stop') throw new Error('stopped');
}
/** The writer took the last batch. */
async function taken(port: MessagePort) {
  const [answer] = (await once(port, 'message')) as unknown[];
  goOn(answer);
}

async function scan(port: MessagePort, file: string) {
  const db = new Database(file, { readonly: true, fileMustExist: true, timeout: 2000 });
  try {
    db.pragma('trusted_schema = OFF');
    db.pragma('query_only = ON');
    db.pragma('temp_store = MEMORY');
    for (const { kind, query } of resolvers) {
      goOn(receiveMessageOnPort(port)?.message);
      const expected = `SELECT e.blob_id,e.owner_id FROM (${query}) e JOIN blobs b ON e.blob_id=b.id`;
      // Staging, review and approval refs are live independently of a saved version.
      const versions =
        kind === 'skill_file'
          ? " AND owner_id NOT GLOB 'review:*' AND owner_id NOT GLOB 'pending:*' AND owner_id NOT GLOB 'stage:*'"
          : '';
      const actual = 'SELECT blob_id,owner_id FROM blob_refs WHERE owner_kind=?' + versions;
      const changes = db.prepare(
        `SELECT * FROM (${expected} EXCEPT ${actual}) UNION ALL SELECT * FROM (${actual} EXCEPT ${expected})`,
      );
      let rows: unknown[] = [];
      for (const row of changes.iterate(kind, kind)) {
        rows.push(row);
        if (rows.length === LIMIT) {
          port.postMessage({ kind, rows });
          await taken(port);
          rows = [];
        }
      }
      if (rows.length) {
        port.postMessage({ kind, rows });
        await taken(port);
      }
    }
  } finally {
    db.close();
  }
  port.postMessage('done');
}

if (!parentPort || typeof workerData !== 'string') throw new Error('Missing database');
void scan(parentPort, workerData).catch(() => {
  parentPort?.postMessage('failed');
});
