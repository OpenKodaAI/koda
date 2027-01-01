/** Storage (L02): the writer connection, migrations, change feed, settings and the data-dir lock. */
export {
  Dimensions,
  SpaceId,
  vectorCorpora,
  vectorDefinition,
  vectorPartition,
  vectorTable,
  type VectorCorpus,
  type VectorLayout,
} from './vector-schema';
export { enableVectors, vectorAvailable } from './vectors';
export { attempt, isUnwritable, openDb, type OpenDbOptions } from './sqlite';
export { writePersistently } from './persistent-write';
export { writeInSlices, type SliceOptions } from './slices';
export { READER_PRAGMAS } from './pragmas.ts';
export type { ReadContext, ReadDefinition, StreamDefinition } from './reads.ts';
export {
  createReaderPool,
  type ReaderPool,
  type ReaderPoolDeps,
  type ReadOptions,
} from './reader-pool';
export { CHECKPOINT_EVERY_MS, keepCheckpoints } from './checkpoints';
export { acquireDataDirLock, type DataDirLock, type LockInfo } from './lock';
export {
  defaultFreeDiskBytes,
  migrationChecksum,
  runMigrations,
  type MigrateOptions,
  type MigrateResult,
  type MigrationStep,
} from './migrate';
export { APP_VERSION_KEY } from './pre-update';
export { MIGRATIONS, type Migration } from './migrations';
export { createChangeFeed, type ChangeFeedOptions } from './change-feed';
export { createSettingsRepository } from './settings';
export { createKernelMeta } from './kernel-meta';
export { createEventCursors, slowestCursor } from './event-cursors';
export {
  createWorkEvents,
  MAX_EVENT_ATTEMPTS,
  RETRY_MS,
  type EventConsumer,
  type StoredEvent,
  type WorkEvents,
} from './event-consumers';
export { publishEvent, type EventPublisher } from './publish-event';
export { createEventStore } from './events';
export type * from './ports';
export { backupCopy, clearRuntimeInstalls } from './backup-copy';
export { backupRead, compactRead, copyRead } from './backup-read';
