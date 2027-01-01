import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { WipeStepResult } from '@koda/contracts/entities/storage';
import { asKodaError } from '../kernel';

/**
 * Entries of the data dir a wipe keeps until the restart (L02 §5.1 "Wipe" column): the database
 * (deleted at the restart, before it opens), the lock, the replace marker and the logs.
 */
const KEPT = new Set([
  'koda.db',
  'koda.db-wal',
  'koda.db-shm',
  'koda.lock',
  'koda.lock.json',
  'koda.lock-journal',
  'koda.replace.json',
  'koda.replace.json.tmp',
  'logs',
]);

export function attempt(step: string, target: string, fn: () => void): WipeStepResult {
  try {
    fn();
    return { step, target, ok: true };
  } catch (error) {
    return { step, target, ok: false, errorKey: asKodaError(error).code };
  }
}

/** Step 7: deletes every entry of `root` but the kept ones; one result row per entry. */
export function deleteDataDirEntries(root: string, mcpRoot?: () => string): WipeStepResult[] {
  const rows = readdirSync(root)
    .sort()
    .filter((name) => !KEPT.has(name))
    .map((name) =>
      attempt('delete', name, () => rmSync(join(root, name), { recursive: true, force: true })),
    );
  if (mcpRoot)
    rows.push(
      attempt('delete', 'mcp-root', () => rmSync(mcpRoot(), { recursive: true, force: true })),
    );
  return rows;
}
