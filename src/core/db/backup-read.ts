import Database from 'better-sqlite3';
import * as z from 'zod';
import { backupCopy, vacuumInto } from './backup-copy.ts';
import { checkpointRead } from './checkpoint-read.ts';
import type { ReadDefinition } from './reads.ts';

/** A whole copy of the database at one moment, without what may not leave it (L02 §5.8). */
export const backupRead: ReadDefinition<{ path: string }, void> = {
  name: 'db.backup',
  input: z.strictObject({ path: z.string().min(1) }),
  snapshot: false,
  wholeFile: true,
  run: ({ conn }, { path }) => backupCopy(conn, path),
};

/** The first step of an export: a copy that still holds everything (L02 §5.10). */
export const copyRead: ReadDefinition<{ path: string }, void> = {
  ...backupRead,
  name: 'db.copy',
  run: ({ conn }, { path }) => vacuumInto(conn, path),
};

/** The last step of an export: no freed page of the copy at `path` keeps what was deleted. */
export const compactRead: ReadDefinition<{ path: string }, void> = {
  ...backupRead,
  name: 'db.compact',
  run(_, { path }) {
    const copy = new Database(path, { fileMustExist: true });
    try {
      copy.pragma('trusted_schema = OFF');
      copy.exec('VACUUM');
    } finally {
      copy.close();
    }
  },
};

export const DB_READS = [backupRead, checkpointRead, copyRead, compactRead];
