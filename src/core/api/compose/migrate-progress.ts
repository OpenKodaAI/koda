import { createEventStore, type Db, type MigrateOptions, type MigrationStep } from '../../db';
import type { BootProgress, CorePorts } from './types';

/**
 * Step 5 of L01 §5.2 as `boot.progress` (§3.6): the migration runner reports each step as it
 * starts (`MigrateOptions.onStep`, L02 §5.4), and this maps it to `{ phase: 'backup', step: 0,
 * of: 1 }` before the pre-migrate backup and `{ phase: 'migrate', step, of }` per migration.
 *
 * Step 5 is synchronous on the Core thread, the backup's `VACUUM INTO` included, so nothing can be
 * said inside of a step. The supervisor gives each one `STEP_TIMEOUT_MS`, and `finished` takes it
 * back to the short limit (R5668).
 */
export function bootProgressOf(
  progress: ((progress: BootProgress) => void) | undefined,
): ((step: MigrationStep) => void) | undefined {
  if (!progress) return undefined;
  return (step) =>
    progress(
      step.phase === 'backup'
        ? { phase: 'backup', step: 0, of: 1 }
        : { phase: 'migrate', step: step.index, of: step.of },
    );
}

/** After the last migration. Without one nothing was said, and nothing has to be taken back. */
export function finished(ports: Pick<CorePorts, 'bootProgress'>, applied: readonly string[]): void {
  const of = applied.length;
  if (of > 0) ports.bootProgress?.({ phase: 'migrate', step: of, of });
}

/** `storage.migrated`, in the transaction of the last migration, so it is there exactly once. */
export function migratedEvent(
  db: Db,
  { clock, ids }: Pick<CorePorts, 'clock' | 'ids'>,
): NonNullable<MigrateOptions['onMigrated']> {
  return (tx, payload) =>
    createEventStore({ db, clock, ids }).append(tx, {
      name: 'storage.migrated',
      principal: 'system',
      payload,
    });
}
