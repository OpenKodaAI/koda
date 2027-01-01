import { join } from 'node:path';
import { readPlain, writePrivate } from '../crash/files';

/**
 * The group of this installation, 0 to 99, drawn once (L29 §2). A release that is open for ten per
 * cent is for the groups 0 to 9. It is never sent anywhere.
 */
export async function rolloutBucket(
  dataDir: string,
  random: () => number,
  log: (message: string) => void,
): Promise<number> {
  const file = join(dataDir, 'update-bucket');
  const text = (await readPlain(file, 16))?.toString('utf8').trim() ?? '';
  if (/^\d{1,2}$/.test(text)) return Number(text);
  const bucket = Math.min(99, Math.floor(random() * 100));
  await writePrivate(file, String(bucket)).catch(() => log('update-bucket was not written'));
  return bucket;
}
