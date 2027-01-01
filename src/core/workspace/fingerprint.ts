import { createHash } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';
import { KodaError } from '../kernel';

/** SHA-256 over one already verified handle. Explicit offsets leave concurrent paged reads intact. */
export async function fingerprintOf(fh: FileHandle): Promise<string> {
  const initial = await fh.stat({ bigint: true });
  if (!initial.isFile() || initial.size > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new KodaError('guardrail.scope_race');
  }
  const hash = createHash('sha256');
  const size = Number(initial.size);
  const block = Buffer.alloc(Math.min(64 * 1024, size));
  for (let at = 0; at < size;) {
    const { bytesRead } = await fh.read(block, 0, Math.min(block.length, size - at), at);
    if (bytesRead === 0) throw new KodaError('guardrail.scope_race');
    hash.update(block.subarray(0, bytesRead));
    at += bytesRead;
  }
  const latest = await fh.stat({ bigint: true });
  if (
    initial.ctimeNs !== latest.ctimeNs ||
    initial.size !== latest.size ||
    initial.ino !== latest.ino ||
    initial.dev !== latest.dev ||
    initial.mtimeNs !== latest.mtimeNs
  ) {
    throw new KodaError('guardrail.scope_race');
  }
  return hash.digest('hex');
}
