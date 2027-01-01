import type { Db, ReadDefinition, ReaderPool } from '../db';

/** Work that reads every page of the database (L02 §5.3). */
export type WholeFile = <I, O>(definition: ReadDefinition<I, O>, input: I) => Promise<O>;

export function createWholeFile(
  db: Pick<Db, 'conn'>,
  readers: Pick<ReaderPool, 'read'> | undefined,
  /** The storage stops. The job is taken again at the next start. */
  stopped?: AbortSignal,
): WholeFile {
  return async (definition, input) =>
    readers
      ? readers.read(definition, input, {
          // A big file on a slow disk takes long, and a computer can sleep meanwhile.
          timeoutMs: null,
          background: true,
          signal: stopped,
        })
      : definition.run({ conn: db.conn, check: () => undefined }, input);
}
