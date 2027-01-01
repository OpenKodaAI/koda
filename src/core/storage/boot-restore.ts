import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import type { Clock, IdGenerator, Logger } from '../kernel';
import { stampOf, scanBackups } from './backups';
import { abandonGoBack, consumeRequest, readRequest, stageGoBack } from './go-back';
import type { StorageLayout } from './layout';
import { stageNext, writeMarker } from './replace';
import { keepCurrent, readAvailable, readInstanceId } from './restore-files';
import { sealNext, type SealOptions } from './seal';

const UNDO_KINDS = new Set(['pre-restore', 'pre-import', 'rolled-back']);

/**
 * "Restore backup" from main's failed-start dialog (L01 §4.1, §6). Runs at boot before
 * `applyPendingReplacement`, while no database is open: with a valid request file, the current
 * database files are kept as `backups/manual/pre-restore-<ts>.db` (a file copy: the database may
 * be the reason the Core failed), the newest backup (undo copies aside) whose head this binary knows is staged as
 * `koda.db.next`. The caller seals it and commits the marker before opening the database.
 * Consuming the request first prevents a backup that fails too from starting a loop. "Go back"
 * keeps its request until it is done (`go-back.ts`).
 */
export function stageRestoreRequest(
  layout: StorageLayout,
  deps: {
    clock: Clock;
    ids: IdGenerator;
    logger: Logger;
    isKnownHead: (head: string) => boolean;
    freeDiskBytes?: (dir: string) => number | undefined;
  },
) {
  const request = readRequest(layout);
  if (request === undefined) return undefined;
  const staged = (goBack: boolean, instanceId: string | undefined) => ({
    goBack,
    instanceId: instanceId ?? readAvailable(layout.next, readInstanceId) ?? deps.ids.ulid(),
    readCurrent: <T>(fn: (conn: Database.Database) => T) => readAvailable(layout.db, fn),
  });
  if (request !== 'invalid' && request.op === 'go-back') {
    try {
      const instanceId = readAvailable(layout.db, readInstanceId);
      const now = deps.clock.now();
      return stageGoBack(layout, request, { ...deps, now }) ? staged(true, instanceId) : undefined;
    } catch (error) {
      abandonGoBack(layout);
      throw error;
    }
  }
  consumeRequest(layout);
  if (existsSync(layout.replaceMarker)) {
    deps.logger.warn('restore request ignored', { reason: 'committed replacement pending' });
    return undefined;
  }
  if (request === 'invalid') {
    deps.logger.warn('restore request ignored', { reason: 'invalid' });
    return undefined;
  }
  // Undo copies (`pre-restore`, `pre-import`) hold the data being replaced: never "the latest".
  const backup = scanBackups(layout).find(
    (candidate) => !UNDO_KINDS.has(candidate.kind) && deps.isKnownHead(candidate.schemaHead),
  );
  if (!backup) {
    deps.logger.warn('restore request ignored', { reason: 'no usable backup' });
    return undefined;
  }
  const instanceId = readAvailable(layout.db, readInstanceId);
  keepCurrent(layout, join(layout.manual, `pre-restore-${stampOf(deps.clock.now())}.db`));
  stageNext(layout, backup.path);
  deps.logger.info('restore request staged', { kind: backup.kind, schemaHead: backup.schemaHead });
  return staged(false, instanceId);
}

/** No host bridge on a synchronous headless boot. The anchor and rows commit together. */
export function sealLocalRestore(
  layout: StorageLayout,
  deps: { clock: Clock; ids: IdGenerator },
  options: SealOptions,
): void {
  try {
    sealNext(layout, deps, options);
    writeMarker(layout, { op: 'swap' });
  } finally {
    if (!existsSync(layout.replaceMarker)) rmSync(layout.next, { force: true });
  }
}
