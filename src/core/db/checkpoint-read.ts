import Database from 'better-sqlite3';
import * as z from 'zod';
import { WRITER_BUSY_TIMEOUT_MS } from './pragmas.ts';
import type { ReadDefinition } from './reads.ts';

/**
 * Copies what the log holds into the database file, in a reader thread (R5518). `PASSIVE` never
 * waits for a reader and never holds the writer back. The connection is its own, because the one of
 * the thread cannot write.
 */
export const checkpointRead: ReadDefinition<object, void> = {
  name: 'db.checkpoint',
  input: z.strictObject({}),
  snapshot: false,
  run({ conn }) {
    const own = new Database(conn.name, { fileMustExist: true });
    try {
      own.pragma(`busy_timeout = ${WRITER_BUSY_TIMEOUT_MS.toString()}`);
      own.pragma('wal_checkpoint(PASSIVE)');
    } finally {
      own.close();
    }
  },
};
