import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import type { BrowserBuild } from '@koda/contracts/browser-builds';

/** The file that `playwright-core` looks for. Koda writes the revision into it. */
const MARKER = 'INSTALLATION_COMPLETE';

export const installFolder = (root: string, revision: string) => join(root, `chromium-${revision}`);
export const markerPath = (folder: string) => join(folder, MARKER);

/** A folder without this exact revision is not an engine (L23 AC 21). */
export function hasMarker(folder: string, revision: string): boolean {
  try {
    return readFileSync(markerPath(folder), 'utf8').trim() === revision;
  } catch {
    return false;
  }
}

/** The disk refused the file. No server can help with that. */
export class NotWritten extends Error {}

const onDisk = <T>(work: Promise<T>) =>
  work.catch((error: unknown) => {
    throw new NotWritten('not written', { cause: error });
  });

/** Writes the stream and says whether it is the pinned file. It stops at the first byte too many. */
export async function saveChecked(input: {
  body: Readable;
  path: string;
  build: Pick<BrowserBuild, 'size' | 'sha256'>;
  signal: AbortSignal;
  onBytes(done: number): void;
}): Promise<boolean> {
  const { build } = input;
  const hash = createHash('sha256');
  const file = await onDisk(open(input.path, 'wx', 0o600));
  let size = 0;
  try {
    for await (const chunk of input.body) {
      input.signal.throwIfAborted();
      const bytes = chunk as Uint8Array;
      size += bytes.byteLength;
      if (size > build.size) return false;
      hash.update(bytes);
      await onDisk(file.write(bytes));
      input.onBytes(size);
    }
    await onDisk(file.sync());
  } finally {
    await file.close();
  }
  return size === build.size && hash.digest('hex') === build.sha256;
}
