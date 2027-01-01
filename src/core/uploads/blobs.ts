import { blobUrl } from '@koda/contracts/entities/storage';
import { Readable } from 'node:stream';
import { READ_BYTES } from '@koda/contracts/entities/uploads';
import type { MainCallParams } from '@koda/contracts/host-bridge';
import type { Principal } from '@koda/contracts/principal';
import type { ContextService } from '@koda/contracts/rpc/context-service';
import { KodaError } from '../kernel';
import type { BlobStreams } from './ports';
import { fingerprintOf } from '../workspace';
import { createDownloads } from './downloads';
import { createOwners, type BlobVisibility } from './blob-owners';
import { createDerivatives } from './derivatives';
import { checkedFile, readRange, recheck, sourceStream } from './source';
import type { UploadResources } from './resources';

type Query = Parameters<ContextService<'blobs'>['url']>[0];
export { blobUrl };

function createStreams(deps: UploadResources): BlobStreams {
  async function* stream(id: string) {
    const info = deps.blobs.info(id);
    if (info?.status !== 'ok' || !info.refs) throw new KodaError('blob.not_found');
    const file = await checkedFile(deps, deps.blobs.pathOf(id));
    try {
      if (file.stat.size !== info.sizeBytes) throw new KodaError('blob.not_found');
      yield* sourceStream(file);
    } finally {
      await file.fh.close();
    }
  }
  return {
    async putStream(stream, { maxBytes, owner, mime }) {
      if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new KodaError('upload.too_large');
      const hold = deps.quota.reserveWorkspace(maxBytes, 'upload');
      try {
        const { id, sizeBytes } = await deps.blobs.put(stream, owner, {
          maxBytes,
          ...(mime ? { mime } : {}),
        });
        return { blobId: id, sizeBytes };
      } finally {
        hold.release();
      }
    },
    getStream: (id) => Readable.from(stream(id), { objectMode: false }),
  };
}

export function createBlobAccess(deps: UploadResources, visibility: BlobVisibility) {
  const downloads = createDownloads(deps, visibility);
  const { authorize, reconcile, reviewFile } = createOwners(deps, visibility, downloads);
  const derivatives = createDerivatives(deps);
  const awaited = deps.db.conn.prepare('select 1 from mirror_blobs where blob_id = ? limit 1');
  function readable(check: () => unknown): boolean {
    try {
      check();
      return true;
    } catch {
      return false;
    }
  }
  async function target(principal: Principal, { blobId, derivative }: Query) {
    const check = () => authorize(principal, blobId);
    // Who may read it is decided after that, by the message that names it. A message of a host can
    // wait for bytes that are here: whoever may read them without it does not wait for the host.
    if (visibility.arrive && deps.blobs.info(blobId)?.status !== 'ok')
      await visibility.arrive(blobId);
    else if (visibility.arrive && awaited.get(blobId)) {
      const comes = visibility.arrive(blobId);
      if (readable(check)) comes.catch(() => undefined);
      else await comes;
    }
    check();
    const id = derivative ? await derivatives.image(blobId, derivative, check) : blobId;
    check();
    const info = authorize(principal, id);
    const resolved = deps.blobs.resolve(id);
    if (!resolved || resolved.size !== info.sizeBytes) throw new KodaError('blob.not_found');
    const file = await checkedFile(deps, resolved.path);
    const reauthorize = () => {
      check();
      authorize(principal, id);
    };
    try {
      reauthorize();
      if (file.stat.size !== info.sizeBytes) throw new KodaError('blob.not_found');
      if (reviewFile(id) && 'blb_' + (await fingerprintOf(file.fh)) !== id)
        throw new KodaError('blob.not_found');
      reauthorize();
      return { file, info, resolved, reauthorize };
    } catch (error) {
      await file.fh.close();
      throw error;
    }
  }
  async function resolve(input: MainCallParams<'blobs.resolve'>) {
    try {
      const { resolved, file, reauthorize } = await target('local-desktop', {
        blobId: input.id,
        derivative: input.derivative,
      });
      await file.fh.close();
      reauthorize();
      return resolved;
    } catch {
      return null;
    }
  }
  const blobs: ContextService<'blobs'> = {
    async url(query, caller) {
      const { file, reauthorize } = await target(caller.principal, query);
      await file.fh.close();
      reauthorize();
      return { url: blobUrl(query.blobId, query.derivative) };
    },
    async read(query, caller) {
      const { offset, length } = query;
      if (length > READ_BYTES || length < 1 || offset < 0)
        throw new KodaError('blob.range_invalid');
      const { file, info, reauthorize } = await target(caller.principal, query);
      const { sizeBytes: totalBytes, mime } = info;
      let data: Buffer;
      try {
        if (offset >= totalBytes && (totalBytes || offset))
          throw new KodaError('blob.range_invalid');
        data = await readRange(file.fh, offset, Math.min(totalBytes - offset, length));
        await recheck(file);
      } finally {
        await file.fh.close();
      }
      reauthorize();
      return { bytes: data.toString('base64'), totalBytes, mime };
    },
  };
  return {
    blobs,
    resolve,
    authorize,
    reconcile,
    derivatives,
    streams: createStreams(deps),
    download: downloads.download,
    async expire() {
      // Calls can fail after storing a derivative but before publishing their result.
      deps.db.write(({ conn }) => {
        conn
          .prepare(
            `delete from native_tool_files where step_id in (
            select f.step_id from native_tool_files f join steps s on s.id=f.step_id
            join messages m on m.id=s.message_id where m.status='deleted')`,
          )
          .run();
        conn
          .prepare(
            `delete from tool_result_images where step_id in (
              select i.step_id from tool_result_images i join tool_calls c on c.step_id=i.step_id
              join steps s on s.id=i.step_id left join messages m on m.id=s.message_id
              where c.status in ('cancelled','failed','skipped','denied') or m.status='deleted')`,
          )
          .run();
      });
      await downloads.expire();
      await derivatives.expire();
    },
  };
}
export type BlobAccess = ReturnType<typeof createBlobAccess>;
