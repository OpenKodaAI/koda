import type { Database as Connection } from 'better-sqlite3';
import * as z from 'zod';
import type { ReadDefinition } from '../db';

/** The checks of the whole file, which run in a reader thread (L02 §5.3). */

export type IntegrityCheck = 'quick_check' | 'integrity_check' | 'foreign_key_check';

export interface IntegrityAnswer {
  /** The first check that fails. */
  failed: IntegrityCheck | null;
  /** Text indexes that are broken in a file that is whole. Each is made again from its rows. */
  indexes: string[];
}

/**
 * L02 §5.9 checks: `quick_check`, or `integrity_check` and `foreign_key_check` when `full`. A
 * corrupt file that cannot even be read counts as failing. SQLite reads the text indexes with both,
 * and what it says about one names FTS5 (R5653).
 */
export const integrityRead: ReadDefinition<{ full: boolean }, IntegrityAnswer> = {
  name: 'storage.integrity',
  wholeFile: true,
  input: z.strictObject({ full: z.boolean() }),
  run({ conn, check }, { full }) {
    const pragma = full ? 'integrity_check' : 'quick_check';
    freshIndexes(conn);
    const said = answersOf(conn, pragma) ?? answersByTable(conn, pragma);
    if (!said?.every((line) => OF_AN_INDEX.test(line))) return { failed: pragma, indexes: [] };
    const broken = said.length === 0 ? [] : textIndexes(conn).filter(isBroken(conn, pragma));
    if (!full) return { failed: null, indexes: broken.map(({ name }) => name) };
    check();
    const indexes = textIndexes(conn)
      .filter((index) => broken.some(({ name }) => name === index.name) || misses(conn, index))
      .map(({ name }) => name);
    check();
    const whole = passes(() => (conn.pragma('foreign_key_check') as unknown[]).length === 0);
    return { failed: whole ? null : 'foreign_key_check', indexes };
  },
};

const OF_AN_INDEX = /\bfts5\b/i;

type Pragma = 'quick_check' | 'integrity_check';
/** What is wrong, one line each: nothing when all is well, and no answer from a file that is lost. */
function answersOf(conn: Connection, pragma: Pragma, table?: string): string[] | undefined {
  try {
    const rows = conn.pragma(table === undefined ? pragma : `${pragma}(${table})`) as object[];
    return rows.map((row) => String(Object.values(row)[0])).filter((line) => line !== 'ok');
  } catch {
    return undefined;
  }
}

/**
 * A text index that lost its own structure ends the whole check without an answer (R5718). Then each
 * table is asked alone. An index of which nothing is said stays an unknown fault of the file.
 */
function answersByTable(conn: Connection, pragma: Pragma): string[] | undefined {
  try {
    const tables = conn
      .prepare<[], string>(
        "select name from sqlite_master where type = 'table' and sql not like 'create virtual%'",
      )
      .pluck()
      .all();
    const broken = textIndexes(conn).filter(isBroken(conn, pragma));
    if (broken.length === 0) return undefined;
    const said = tables.map((table) => answersOf(conn, pragma, table));
    if (said.some((lines) => lines === undefined)) return undefined;
    return [...said.flatMap((lines) => lines ?? []), ...broken.map(({ name }) => `fts5 ${name}`)];
  } catch {
    return undefined;
  }
}

interface TextIndex {
  name: string;
  /** The table whose rows it holds. An index without one keeps their text itself. */
  rows: { table: string; key: string } | null;
}

/**
 * FTS5 keeps the structure of an index in the connection, and looks whether another connection
 * changed it when a query opens the table, but not when a check does. Without this the second check
 * of a process calls every index broken that was written since the first (R5718).
 */
function freshIndexes(conn: Connection): void {
  try {
    for (const { name } of textIndexes(conn))
      passes(() => conn.prepare(`select rowid from ${name} limit 1`).get() !== undefined);
  } catch {
    // A file that does not even give its schema. The check says so.
  }
}

/** The names come from the schema, and each is one word. */
function textIndexes(conn: Connection): TextIndex[] {
  const made = conn
    .prepare<[], { name: string; sql: string }>(
      "select name, sql from sqlite_master where sql like 'create virtual table%using fts5%'",
    )
    .all();
  return made.map(({ name, sql }) => {
    const [, table] = /\bcontent\s*=\s*'(\w+)'/i.exec(sql) ?? [];
    const [, key = 'rowid'] = /\bcontent_rowid\s*=\s*'(\w+)'/i.exec(sql) ?? [];
    return { name, rows: table === undefined ? null : { table, key } };
  });
}

const isBroken = (conn: Connection, pragma: Pragma) => (index: TextIndex) =>
  answersOf(conn, pragma, index.name)?.length !== 0;

/** SQLite does not compare an index with the rows of another table. Each row has one size in it. */
function misses(conn: Connection, { name, rows }: TextIndex): boolean {
  if (rows === null) return false;
  const kept = `select ${rows.key} as id from ${rows.table}`;
  const held = `select id from ${name}_docsize`;
  const differs = `select exists(${kept} except ${held}) or exists(${held} except ${kept})`;
  return !passes(() => conn.prepare(differs).pluck().get() === 0);
}

function passes(test: () => boolean): boolean {
  try {
    return test();
  } catch {
    return false;
  }
}

export const STORAGE_READS = [integrityRead];
