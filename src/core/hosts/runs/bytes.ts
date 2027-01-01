import { open } from 'node:fs/promises';
import { PassThrough } from 'node:stream';
import { once } from 'node:events';
import { LINK_LIMITS } from '@koda/contracts/link/shared';
import { KodaError } from '../../kernel';
import type { CoreSession } from '../link/ports';
import type { HostRunsDeps } from './ports';

/**
 * Files between this desktop and a host, asked for by their digest and moved in pieces (L24b
 * §5.16). A file that comes from a host is written only when its bytes have the digest that names
 * it, so a host can never change one that is here.
 */

/** The most that one mirrored file may have: the size of the largest upload (L14). */
const MAX_BYTES = 100 * 1_048_576;
const HAVE_PAGE = 1_000;

export function createLinkBytes({ blobs, files }: Pick<HostRunsDeps, 'blobs' | 'files'>) {
  /** Two that look at one file at the same time bring it once. */
  const coming = new Map<string, Promise<void>>();

  async function send({ call, signal }: CoreSession, id: string): Promise<void> {
    const info = blobs.info(id);
    if (info?.status !== 'ok') throw new KodaError('blob.not_found', { params: { id } });
    const file = await open(blobs.pathOf(id), 'r');
    try {
      for (let offset = 0; ;) {
        const buffer = new Uint8Array(Math.min(LINK_LIMITS.chunkBytes, info.sizeBytes - offset));
        const { bytesRead } = await file.read(buffer, 0, buffer.byteLength, offset);
        const final = offset + bytesRead >= info.sizeBytes;
        if (bytesRead === 0 && !final) throw new KodaError('blob.not_found', { params: { id } });
        const chunk = buffer.subarray(0, bytesRead);
        await call.hostlink.blobs.put({ id, offset, chunk, final }, { signal });
        if (final) return;
        offset += bytesRead;
      }
    } finally {
      await file.close();
    }
  }

  async function receive({ hostId, call, signal }: CoreSession, id: string): Promise<void> {
    const bytes = new PassThrough();
    bytes.on('error', () => undefined);
    const owner = { kind: 'host_run' as const, id: `link:${hostId}:${id}` };
    const written = blobs.put(bytes, owner, {
      ...{ expectedId: id, maxBytes: MAX_BYTES },
      bind: (tx) => {
        files.arrived(tx, hostId, id);
        blobs.removeRef(tx, id, owner);
      },
    });
    written.catch(() => undefined);
    try {
      for (let offset = 0; ;) {
        const length = LINK_LIMITS.chunkBytes;
        const { chunk, final } = await call.hostlink.blobs.read({ id, offset, length }, { signal });
        if (chunk.byteLength === 0 && !final) throw new KodaError('blob.range_invalid');
        offset += chunk.byteLength;
        if (!bytes.write(chunk)) await Promise.race([once(bytes, 'drain'), written]);
        if (final) break;
      }
      bytes.end();
      await written;
    } catch (error) {
      bytes.destroy(new KodaError('rpc.cancelled'));
      throw error;
    }
  }

  return {
    /** Sends what the host does not have. */
    async push(session: CoreSession, ids: readonly string[]): Promise<void> {
      for (let from = 0; from < ids.length; from += HAVE_PAGE) {
        const page = ids.slice(from, from + HAVE_PAGE);
        const { missing } = await session.call.hostlink.blobs.have({ ids: page });
        // Only what was asked for: the host does not choose what it gets.
        for (const id of page) if (missing.includes(id)) await send(session, id);
      }
    },
    /**
     * Brings a file that a mirrored message names. The host has to send it also when its bytes are
     * here already: only then it has shown that it knows more of the file than its name (R5319).
     */
    fetch(session: CoreSession, id: string): Promise<void> {
      const key = `${session.hostId}:${id}`;
      const known = coming.get(key);
      if (known) return known;
      const mine = receive(session, id).finally(() => coming.delete(key));
      coming.set(key, mine);
      return mine;
    },
  };
}
export type LinkBytes = ReturnType<typeof createLinkBytes>;
