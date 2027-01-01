import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RESTORE_REQUEST_FILE, type RestoreRequest } from '@koda/contracts/restore-request';

/**
 * "Restore backup" (L01 §4.1, §6): leaves the request for the next Core start, which stages the
 * newest usable backup through L02's replace marker before the database opens (the Core's
 * `applyRestoreRequest`). Written atomically (temp file + rename), owner-only.
 */
export function writeRestoreRequest(dataDir: string, now: Date): void {
  const request: RestoreRequest = { op: 'restore-latest', requestedAt: now.toISOString() };
  const file = join(dataDir, RESTORE_REQUEST_FILE);
  writeFileSync(`${file}.tmp`, JSON.stringify(request), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}
