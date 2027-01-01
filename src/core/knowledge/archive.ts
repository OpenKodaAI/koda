import { officeMime } from '../uploads';
import { readZipBytes, validateArchiveEntries, AGENT_ARCHIVE_LIMITS } from '../storage';
import type { IngestWorker } from './worker';

export async function unpack(
  worker: IngestWorker,
  bytes: Uint8Array,
  mime: string,
  signal: AbortSignal,
) {
  if (mime === 'application/zip') {
    const files = await readZipBytes(bytes, signal);
    return { files, office: officeMime(files) };
  }
  const files = await worker.tar(bytes, signal);
  validateArchiveEntries(
    files.map((f) => ({ name: f.name, type: 'file', size: f.bytes.length })),
    AGENT_ARCHIVE_LIMITS,
  );
  return { files, office: undefined };
}
