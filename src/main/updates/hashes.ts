import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';

/** Of a file that is too large to hold. */
export async function hashesOf(
  file: string,
): Promise<{ bytes: number; sha512: string; blake2b: Buffer }> {
  const [sha512, blake2b] = [createHash('sha512'), createHash('blake2b512')];
  let bytes = 0;
  const handle = await open(file, 'r');
  for await (const piece of handle.createReadStream()) {
    const data = piece as Buffer;
    bytes += data.byteLength;
    sha512.update(data);
    blake2b.update(data);
  }
  return { bytes, sha512: sha512.digest('base64'), blake2b: blake2b.digest() };
}
