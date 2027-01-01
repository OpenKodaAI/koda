import { statSync } from 'node:fs';
import { enableVectors, READER_PRAGMAS } from '../db';
export async function openRankReader(file: string) {
  const { default: Database } = await import('better-sqlite3');
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    for (const pragma of READER_PRAGMAS) db.pragma(pragma);
    enableVectors(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

type Reader = Awaited<ReturnType<typeof openRankReader>>;

function identity(file: string) {
  const { dev, ino } = statSync(file, { bigint: true });
  return dev + ':' + ino;
}

export function rankReader(file: string, platform = process.platform) {
  let resident: { key: string; db: Reader } | undefined;
  function close() {
    resident?.db.close();
    resident = undefined;
  }
  // Requests on a worker channel are serialized. Windows disallows replacing
  // an open SQLite file, while POSIX can change its identity between calls.
  async function read<T>(query: (db: Reader) => T) {
    try {
      const key = platform === 'win32' ? undefined : identity(file);
      if (resident && key !== resident.key) close();
      if (!resident) {
        const db = await openRankReader(file);
        resident = { key: key ?? '', db };
        if (key !== undefined && identity(file) !== key) throw new Error('database replaced');
      }
      return query(resident.db);
    } catch (error) {
      close();
      throw error;
    } finally {
      if (platform === 'win32') close();
    }
  }
  return { read, close };
}
