import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** A ULID: the time, and 80 bits of chance. */
export function newId(now: number, random: (bytes: number) => Uint8Array = randomBytes): string {
  let bits = BigInt(Math.trunc(now));
  for (const byte of random(10)) bits = (bits << 8n) | BigInt(byte);
  return Array.from({ length: 26 }, (_, index) => {
    return CROCKFORD[Number((bits >> BigInt((25 - index) * 5)) & 31n)] ?? '0';
  }).join('');
}

/** The time in a ULID. */
export const timeOf = (id: string): number =>
  [...id.slice(0, 10)].reduce((time, char) => time * 32 + CROCKFORD.indexOf(char), 0);

/** All of it or nothing, and only for this person: 0600 in a folder of 0700. */
export async function writePrivate(file: string, text: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const part = `${file}.tmp`;
  await rm(part, { force: true });
  try {
    const handle = await open(part, 'wx', 0o600);
    try {
      await handle.writeFile(text);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(part, file);
  } catch (error) {
    await rm(part, { force: true });
    throw error;
  }
}

/** The bytes of an ordinary file up to a limit. A link, a folder and a larger one are none. */
export async function readPlain(file: string, max: number): Promise<Buffer | undefined> {
  // Windows has no such flag, and there a link needs the rights of an administrator.
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(
    () => undefined,
  );
  if (!handle) return undefined;
  try {
    const info = await handle.stat();
    return info.isFile() && info.size <= max ? await handle.readFile() : undefined;
  } catch {
    return undefined;
  } finally {
    await handle.close();
  }
}
