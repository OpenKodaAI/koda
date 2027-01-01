import type { WriteTx } from '../../db';

/**
 * What a person calls the models of a notice. The events of the log keep the ids. Two accounts can
 * have the same model, so those names also say whose it is. A model that is gone keeps its own part of
 * the id, `<connection>:<slug>`.
 */
export function modelNames(tx: Pick<WriteTx, 'conn'>, ...ids: string[]): string[] {
  const find = tx.conn.prepare<[string], { model: string | null; connection: string }>(
    `select m.profile_json ->> '$.name' as model, c.name as connection
       from models m join provider_connections c on c.id = m.connection_id where m.id = ?`,
  );
  const rows = ids.map((id) => {
    const row = find.get(id);
    return { name: row?.model || id.slice(id.indexOf(':') + 1), connection: row?.connection };
  });
  return rows.map(({ name, connection }, i) =>
    connection && rows.some((other, j) => j !== i && other.name === name)
      ? `${name} (${connection})`
      : name,
  );
}
