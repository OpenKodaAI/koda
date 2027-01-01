/** L02 §5.2. Reader threads import this file as it is, so it imports nothing. */

/** A foreign process holding the write lock delays a write up to 2 s, then `db.busy`. */
export const WRITER_BUSY_TIMEOUT_MS = 2_000;

/** SQLite may reduce or disable mapping on some platforms. */
export const MAPPED = 'mmap_size = 268435456';
/** A mapped page counts as memory of the process until the system takes it back (L27 B13). */
export const UNMAPPED = 'mmap_size = 0';

const SHARED_PRAGMAS = [
  'trusted_schema = OFF',
  'foreign_keys = ON',
  `busy_timeout = ${WRITER_BUSY_TIMEOUT_MS.toString()}`,
  'temp_store = MEMORY',
  MAPPED,
] as const;
export const READER_PRAGMAS = [
  ...SHARED_PRAGMAS,
  'cache_size = -16384',
  'query_only = ON',
] as const;
export const WRITER_PRAGMAS = [
  'journal_mode = WAL',
  'synchronous = NORMAL',
  ...SHARED_PRAGMAS,
  'cache_size = -65536',
  'wal_autocheckpoint = 1000',
  'journal_size_limit = 67108864',
] as const;
