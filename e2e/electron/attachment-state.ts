import { join } from 'node:path';
import Database from 'better-sqlite3';

/** The public RPC deliberately cannot enumerate pending uploads. Read only counts in the disposable profile. */
export function attachmentState(dataDir: string) {
  const db = new Database(join(dataDir, 'koda.db'), { readonly: true, fileMustExist: true });
  try {
    return db
      .prepare(
        `select
      (select count(*) from uploads_pending) pending,
      (select count(*) from blob_refs where owner_kind='upload') uploads,
      (select count(*) from blob_refs where owner_kind='attachment') attachments`,
      )
      .get();
  } finally {
    db.close();
  }
}
