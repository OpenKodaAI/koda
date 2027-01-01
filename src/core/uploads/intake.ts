import { basename } from 'node:path';
import * as z from 'zod';
import { CHUNK_BYTES, UploadIdSchema, type UploadRef } from '@koda/contracts/entities/uploads';
import type { Principal } from '@koda/contracts/principal';
import type { ContextService } from '@koda/contracts/rpc/context-service';
import { KodaError } from '../kernel';
import type { SpaceReservation } from '../storage';
import { FILE_BYTES } from './media-schema';
import {
  beginReceipt,
  bindReceipt,
  createClaims,
  discardReceipt,
  receipt,
  HOUR,
  type Begin,
} from './receipts';
import type { FileIdentity, UploadResources } from './resources';
import { checkedFile, inspectFile, sourceStream, type Opened } from './source';
import { createStage } from './stage';

export function createIntake(deps: UploadResources) {
  const { clock, db, mutex, quota, blobs, feed } = deps;
  const claims = createClaims(deps);
  const stage = createStage(deps);
  const holds = new Map<string, SpaceReservation>();
  const close = () => {
    for (const hold of holds.values()) hold.release();
    holds.clear();
  };
  const release = (id: string) => {
    holds.get(id)?.release();
    holds.delete(id);
  };
  function ensureReservation(id: string, size: number) {
    if (!holds.has(id)) holds.set(id, quota.reserveWorkspace(size, 'upload'));
  }
  const current = (owner: Principal, id: string) => receipt(db, owner, id, clock.now());
  const result = <T>(value: T) => ({ value, changeSeq: feed.head() });
  const discard = (id: string) => {
    db.write((tx) => discardReceipt(deps, tx, id));
    release(id);
  };
  function reserve(id: string, input: Begin, principal: Principal) {
    if (input.size > FILE_BYTES) throw new KodaError('upload.too_large');
    if (!input.name.trim() || /[/\\\p{Cc}]/u.test(input.name))
      throw new KodaError('rpc.invalid_input');
    ensureReservation(id, input.size);
    try {
      db.write((tx) => beginReceipt(tx, principal, id, input, clock.now()));
    } catch (error) {
      release(id);
      throw error;
    }
  }
  async function begin(input: Begin, principal: Principal) {
    const uploadId = deps.ids.next('upl');
    return mutex.run(uploadId, async () => {
      reserve(uploadId, input, principal);
      try {
        await stage.create(uploadId);
      } catch (error) {
        discard(uploadId);
        throw error;
      }
      return result({ uploadId, chunkBytes: CHUNK_BYTES } as const);
    });
  }
  async function append(principal: Principal, id: string, offset: number, encoded: string) {
    const row = current(principal, id);
    if (row.blob_id) throw new KodaError('upload.expired');
    if (row.received_bytes !== offset) throw new KodaError('upload.offset_mismatch');
    const bytes = Buffer.from(encoded, 'base64');
    if (!bytes.length || bytes.toString('base64') !== encoded)
      throw new KodaError('rpc.invalid_input');
    const received = offset + bytes.length;
    if (bytes.length > CHUNK_BYTES || received > row.declared_size)
      throw new KodaError('upload.too_large');
    ensureReservation(id, row.declared_size);
    await stage.append(id, bytes, offset);
    db.write(({ conn }) => {
      current(principal, id);
      conn
        .prepare('UPDATE uploads_pending SET received_bytes=?, expires_at=? WHERE id=?')
        .run(received, clock.now() + HOUR, id);
    });
    return result({ received });
  }
  async function finish(principal: Principal, id: string, file: Opened, sha256?: string) {
    const row = current(principal, id);
    if (file.stat.size !== row.declared_size) throw new KodaError('upload.hash_mismatch');
    const inspection = await inspectFile(deps, file, row.name);
    await blobs.put(
      sourceStream(file),
      { kind: 'upload', id },
      {
        mime: inspection.mime,
        maxBytes: row.declared_size,
        ...(sha256 ? { expectedId: 'blb_' + sha256 } : {}),
        bind: (tx, blobId, size) =>
          bindReceipt(tx, row, principal, blobId, size, inspection, clock.now()),
      },
    );
    release(id);
    return claims.inspect(principal, id);
  }
  async function commit(principal: Principal, id: string, sha256: string) {
    const row = current(principal, id);
    if (row.blob_id) throw new KodaError('upload.expired');
    if (row.received_bytes !== row.declared_size) throw new KodaError('upload.offset_mismatch');
    ensureReservation(id, row.declared_size);
    try {
      if (row.declared_hash && row.declared_hash !== sha256)
        throw new KodaError('upload.hash_mismatch');
      const file = await checkedFile(deps, await stage.path(id));
      try {
        return result(await finish(principal, id, file, sha256));
      } finally {
        await file.fh.close();
      }
    } catch (error) {
      if (
        error instanceof KodaError &&
        ['upload.hash_mismatch', 'upload.image_too_large', 'upload.expired'].includes(error.code)
      )
        discard(id);
      throw error;
    } finally {
      if (!holds.has(id)) await stage.remove(id);
    }
  }
  function redeem(token: string, clientId: string): { path: string; identity?: FileIdentity } {
    try {
      const pick = deps.paths.redeem(token, clientId);
      if (pick.kind === 'file') return pick;
    } catch {
      throw new KodaError('upload.grant_invalid');
    }
    throw new KodaError('upload.grant_invalid');
  }
  async function fromGrant(principal: Principal, clientId: string, token: string) {
    const pick = redeem(token, clientId);
    const id = deps.ids.next('upl');
    const file = await checkedFile(deps, pick.path, false, pick.identity);
    try {
      reserve(id, { name: basename(file.path), size: file.stat.size }, principal);
      try {
        return await finish(principal, id, file);
      } catch (error) {
        discard(id);
        throw error;
      }
    } finally {
      await file.fh.close();
    }
  }
  async function expire() {
    const expired = db.conn
      .prepare('SELECT id FROM uploads_pending WHERE expires_at<=?')
      .pluck()
      .all(clock.now());
    for (const raw of expired) {
      const id = UploadIdSchema.parse(raw);
      await mutex.run(id, async () => {
        if (
          !db.conn
            .prepare('SELECT 1 FROM uploads_pending WHERE id=? AND expires_at<=?')
            .get(id, clock.now())
        )
          return;
        discard(id);
        await stage.remove(id);
      });
    }
  }
  async function recover() {
    await expire();
    const live = db.conn
      .prepare('SELECT id,declared_size FROM uploads_pending WHERE blob_id IS NULL')
      .all();
    for (const raw of live) {
      const row = z
        .object({ id: UploadIdSchema, declared_size: z.int().min(0).max(FILE_BYTES) })
        .parse(raw);
      if (holds.has(row.id)) continue;
      try {
        const file = await checkedFile(deps, await stage.path(row.id));
        await file.fh.close();
      } catch {
        discard(row.id);
        continue;
      }
      try {
        ensureReservation(row.id, row.declared_size);
      } catch (error) {
        // A temporarily full workspace must not destroy a resumable upload.
        if (
          !(error instanceof KodaError) ||
          !['upload.quota', 'storage.disk_full'].includes(error.code)
        )
          throw error;
      }
    }
    await stage.recoverOrphans();
  }
  const uploads = {
    begin: (input, caller) => begin(input, caller.principal),
    append: (input, caller) =>
      mutex.run(input.uploadId, () =>
        append(caller.principal, input.uploadId, input.offset, input.bytes),
      ),
    commit: (input, caller) =>
      mutex.run(input.uploadId, () => commit(caller.principal, input.uploadId, input.sha256)),
    cancel: ({ uploadId }, caller) =>
      mutex.run(uploadId, async () => {
        if (
          db.conn
            .prepare('SELECT 1 FROM uploads_pending WHERE id=? AND principal=?')
            .get(uploadId, caller.principal)
        ) {
          discard(uploadId);
          await stage.remove(uploadId);
        }
        return result({ ok: true as const });
      }),
    async fromPaths({ grants }, caller) {
      if (caller.principal !== 'local-desktop') throw new KodaError('rpc.forbidden');
      const files: UploadRef[] = [];
      try {
        for (const grant of grants)
          files.push(await fromGrant(caller.principal, caller.clientId, grant));
        return result(files);
      } catch (error) {
        for (const file of files) discard(file.uploadId);
        throw error;
      }
    },
  } satisfies ContextService<'uploads'>;
  return { uploads, claims, expire, recover, close };
}
export type Intake = ReturnType<typeof createIntake>;
