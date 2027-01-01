import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import * as z from 'zod';

const Marker = z.object({ op: z.literal('wipe'), phase: z.literal('done') });

/** What a finished wipe of the Core leaves for its next start (L02 §5.11), which never comes. */
const LEFT = /^(?:koda\.(?:db|lock|replace\.json)(?:[-.].*)?|logs)$/;

/**
 * Deletes the rest after `--prepare-removal --wipe-data`, when the Core has ended. Only the marker
 * of a finished wipe allows it: a person who kept the data, and a wipe that stopped on its way,
 * keep every file.
 */
export function finishWipe(dataDir: string): boolean {
  const marker = join(dataDir, 'koda.replace.json');
  try {
    Marker.parse(JSON.parse(readFileSync(marker, 'utf8')));
    const rest = readdirSync(dataDir).filter((name) => LEFT.test(name));
    for (const name of rest.filter((one) => one !== 'koda.replace.json'))
      rmSync(join(dataDir, name), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    // Last: until then the next start of Koda would finish the wipe.
    rmSync(marker, { force: true });
    return true;
  } catch {
    return false;
  }
}
