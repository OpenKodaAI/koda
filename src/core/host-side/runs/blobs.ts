import { open } from 'node:fs/promises';
import { PassThrough } from 'node:stream';
import { once } from 'node:events';
import { LINK_LIMITS } from '@koda/contracts/link/shared';
import { KodaError } from '../../kernel';
import { createKeyedMutex } from '../../storage';
import type { HostRunsDeps } from './ports';

/**
 * The bytes of the link (L24b §5.16). They are asked for and sent by their digest, in pieces and in
 * order. A file that arrives has no owner yet: the start that names it takes it, and one that no
 * start takes is cleaned up a day later like every other file nobody owns.
 */

/** A file that comes in. Its bytes go to disk as they arrive. */
interface Incoming {
  bytes: PassThrough;
  at: number;
  written: Promise<unknown>;
}

export function createLinkBlobs({ blobs }: Pick<HostRunsDeps, 'blobs'>) {
  const incoming = new Map<string, Incoming>();
  const turns = createKeyedMutex();
  const here = (id: string) => blobs.info(id)?.status === 'ok';

  function drop(id: string): void {
    const file = incoming.get(id);
    incoming.delete(id);
    file?.bytes.destroy(new KodaError('rpc.cancelled'));
  }

  function begin(id: string): Incoming {
    drop(id);
    const bytes = new PassThrough();
    const owner = { kind: 'host_run' as const, id: `link:${id}` };
    const written = blobs.put(bytes, owner, {
      expectedId: id,
      bind: (tx) => blobs.removeRef(tx, id, owner),
    });
    // The one who sends the last piece hears of a failure. Before that nobody listens.
    written.catch(() => undefined);
    bytes.on('error', () => undefined);
    const file = { bytes, at: 0, written };
    incoming.set(id, file);
    return file;
  }

  async function take(id: string, offset: number, chunk: Uint8Array, final: boolean) {
    if (here(id)) return;
    const file = offset === 0 ? begin(id) : incoming.get(id);
    if (!file || file.at !== offset) {
      drop(id);
      throw new KodaError('upload.offset_mismatch');
    }
    file.at += chunk.byteLength;
    const flows = file.bytes.write(chunk);
    if (final) {
      file.bytes.end();
      incoming.delete(id);
      await file.written;
    } else if (!flows) await Promise.race([once(file.bytes, 'drain'), file.written]);
  }

  return {
    have: ({ ids }: { ids: readonly string[] }) => ({
      missing: [...new Set(ids)].filter((id) => !here(id)),
    }),
    async put(input: { id: string; offset: number; chunk: Uint8Array; final: boolean }) {
      await turns.run(input.id, () => take(input.id, input.offset, input.chunk, input.final));
      return { ok: true as const };
    },
    async read({ id, offset, length }: { id: string; offset: number; length: number }) {
      const info = blobs.info(id);
      if (info?.status !== 'ok') throw new KodaError('blob.not_found', { params: { id } });
      if (offset > info.sizeBytes) throw new KodaError('blob.range_invalid');
      const size = Math.min(length, LINK_LIMITS.chunkBytes, info.sizeBytes - offset);
      const file = await open(blobs.pathOf(id), 'r');
      try {
        const chunk = new Uint8Array(size);
        const { bytesRead } = await file.read(chunk, 0, size, offset);
        return {
          chunk: chunk.subarray(0, bytesRead),
          final: offset + bytesRead >= info.sizeBytes,
        };
      } finally {
        await file.close();
      }
    },
    /** The link is over. What was half here comes again from its start. */
    stop(): void {
      for (const id of [...incoming.keys()]) drop(id);
    },
  };
}
