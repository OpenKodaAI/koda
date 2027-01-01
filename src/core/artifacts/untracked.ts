import { digest } from './derive';
import type { Stats } from 'node:fs';
import type { Db } from '../db';
import { fileKey } from './paths';
import type { Row } from './rows';

const fingerprint = (key: string | null, size: number, mtime: number) =>
  digest(JSON.stringify([key, size, Math.trunc(mtime)]));

interface Exclusion {
  path_hash: string;
  fingerprint: string;
}

// Only automatic discovery observes this marker. It never grants access to a file.
export function untracked(db: Db) {
  const all = db.conn.prepare(
    'select path_hash,fingerprint from artifact_untracked where agent_id=?',
  );
  const remove = db.conn.prepare('delete from artifact_untracked where agent_id=? and path_hash=?');
  const mark = db.conn.prepare(`insert into artifact_untracked(agent_id,path_hash,fingerprint)
    values(?,?,?) on conflict(agent_id,path_hash) do update set fingerprint=excluded.fingerprint`);
  function remember(row: Row) {
    if (!row.host_id)
      mark.run(
        row.agent_id,
        digest(row.path),
        fingerprint(row.file_key, row.size_bytes, row.mtime_ms),
      );
  }
  function forget(row: Row) {
    if (!row.host_id && row.state === 'present') remove.run(row.agent_id, digest(row.path));
  }
  function filter(agentId: string, current: Map<string, Stats>, partial = false) {
    const entries = all.all(agentId) as Exclusion[];
    if (!entries.length) return false;
    const stale = new Map(entries.map((entry) => [entry.path_hash, entry.fingerprint]));
    for (const [path, file] of current) {
      const key = digest(path);
      const known = stale.get(key);
      if (known && known === fingerprint(fileKey(file), file.size, file.mtimeMs)) {
        current.delete(path);
        stale.delete(key);
      }
    }
    if (partial || !stale.size) return false;
    db.write(() => {
      for (const key of stale.keys()) remove.run(agentId, key);
    });
    return true;
  }
  return { remember, forget, filter };
}
