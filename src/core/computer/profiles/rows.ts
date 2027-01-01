import type { BrowserProfileView } from '@koda/contracts/entities/computer';
import type { Db, WriteTx } from '../../db';

export interface ProfileRow {
  id: string;
  kind: BrowserProfileView['kind'];
  name: string | null;
  name_key: string | null;
  agent_id: string | null;
  host_id: string | null;
  engine: BrowserProfileView['engine'];
  size_bytes: number;
  created_at: number;
  last_used_at: number | null;
}

/** The table `browser_profiles` (L23 §2.1). */
export function profileRows(db: Db) {
  const { conn } = db;
  const one = conn.prepare<[string], ProfileRow>('SELECT * FROM browser_profiles WHERE id = ?');
  const list = conn.prepare<[], ProfileRow>(
    `SELECT * FROM browser_profiles
      ORDER BY CASE kind WHEN 'shared' THEN 0 WHEN 'named' THEN 1 ELSE 2 END, name_key, created_at, id
      LIMIT 1000`,
  );
  const shared = conn.prepare<[], ProfileRow>(
    "SELECT * FROM browser_profiles WHERE kind = 'shared' AND host_id IS NULL",
  );
  const ofAgent = conn.prepare<[string], ProfileRow>(
    "SELECT * FROM browser_profiles WHERE kind = 'agent' AND agent_id = ?",
  );
  const named = conn.prepare<[string], ProfileRow>(
    "SELECT * FROM browser_profiles WHERE kind = 'named' AND name_key = ? AND host_id IS NULL",
  );
  return {
    get: (id: string) => one.get(id),
    list: () => list.all(),
    shared: () => shared.get(),
    ofAgent: (agentId: string) => ofAgent.all(agentId),
    byName: (key: string) => named.get(key),
    insert(
      tx: WriteTx,
      row: Pick<ProfileRow, 'id' | 'kind' | 'engine' | 'created_at'> & Partial<ProfileRow>,
    ) {
      tx.conn
        .prepare(
          `INSERT INTO browser_profiles (id, kind, name, name_key, agent_id, engine, created_at)
           VALUES (@id, @kind, @name, @name_key, @agent_id, @engine, @created_at)`,
        )
        .run({ name: null, name_key: null, agent_id: null, ...row });
    },
    rename(tx: WriteTx, id: string, name: string, key: string) {
      tx.conn
        .prepare('UPDATE browser_profiles SET name = ?, name_key = ? WHERE id = ?')
        .run(name, key, id);
    },
    used(tx: WriteTx, id: string, at: number, size: number, engine: ProfileRow['engine']) {
      return tx.conn
        .prepare(
          'UPDATE browser_profiles SET last_used_at = ?, size_bytes = ?, engine = ? WHERE id = ?',
        )
        .run(at, size, engine, id).changes;
    },
    cleared(tx: WriteTx, id: string) {
      tx.conn
        .prepare('UPDATE browser_profiles SET last_used_at = NULL, size_bytes = 0 WHERE id = ?')
        .run(id);
    },
    remove(tx: WriteTx, id: string) {
      tx.conn.prepare('DELETE FROM browser_profiles WHERE id = ?').run(id);
    },
  };
}
