import type Database from 'better-sqlite3';
import { Dimensions, SpaceId, vectorCorpora, vectorDefinition, vectorTable } from '../db';
import type { SchemaObject } from './schema-hash';

type Catalog = Map<string, SchemaObject>;

function take(
  rows: Catalog,
  type: string,
  name: string,
  table: string,
  definitions: readonly (string | null)[],
) {
  const row = rows.get(name);
  if (!row || row.type !== type || row.tbl_name !== table || !definitions.includes(row.sql))
    return false;
  return rows.delete(name);
}

/** The pinned vec0 0.1.9 partition layout is also verifiable without a native extension. */
function shadows(name: string, rows: Catalog) {
  const tables = [
    [
      '_chunks',
      '(chunk_id INTEGER PRIMARY KEY AUTOINCREMENT,size INTEGER NOT NULL,sequence_id integer,partition00,validity BLOB NOT NULL, rowids BLOB NOT NULL)',
    ],
    ['_info', ' (key text primary key, value any)'],
    [
      '_rowids',
      '(rowid INTEGER PRIMARY KEY AUTOINCREMENT,id,chunk_id INTEGER,chunk_offset INTEGER)',
    ],
    ['_vector_chunks00', '(rowid PRIMARY KEY,vectors BLOB NOT NULL)'],
  ] as const;
  for (const [suffix, columns] of tables) {
    const shadow = name + suffix;
    if (!take(rows, 'table', shadow, shadow, [`CREATE TABLE "${shadow}"${columns}`])) return false;
    if (
      (suffix === '_info' || suffix === '_vector_chunks00') &&
      !take(rows, 'index', 'sqlite_autoindex_' + shadow + '_1', shadow, [null])
    )
      return false;
  }
  return true;
}

export function matchesVectors(conn: Database.Database, extras: readonly SchemaObject[]) {
  const rows = new Map(extras.map((row) => [row.name, row]));
  if (rows.size !== extras.length) return false;
  const spaces = conn.prepare('select id, dimensions from embedding_spaces').iterate() as Iterable<{
    id: unknown;
    dimensions: unknown;
  }>;
  for (const space of spaces) {
    const id = SpaceId.safeParse(space.id);
    const dims = Dimensions.safeParse(space.dimensions);
    if (!id.success || !dims.success) return false;
    for (const corpus of vectorCorpora) {
      const name = vectorTable(corpus, id.data);
      const definitions = [
        vectorDefinition(corpus, id.data, dims.data, 'legacy'),
        vectorDefinition(corpus, id.data, dims.data, 'current'),
      ];
      if (!take(rows, 'table', name, name, definitions) || !shadows(name, rows)) return false;
    }
  }
  return rows.size === 0;
}
