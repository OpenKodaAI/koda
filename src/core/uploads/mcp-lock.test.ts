import { it, expect } from 'vitest';
import { migratedTestDb } from '../db/testing';
import { testUpload, device, desktop } from './test-upload';
import { createBlobAccess } from './blobs';

it('reconciles only the exact server lock without granting desktop or device reads', async ({
  onTestFinished,
}) => {
  const t = migratedTestDb();
  const u = testUpload(t);
  onTestFinished(async () => {
    await u.close();
    t.close();
  });
  const service = createBlobAccess(u.deps, {
    agent: () => true,
    conversation: () => true,
    skill: () => true,
    template: () => true,
  });
  const owner = { kind: 'mcp_lock', id: 'mcp_test' } as const;
  const { id: blobId } = await u.deps.blobs.put(Buffer.from('lockfile'), owner);
  t.db.conn
    .prepare(
      `INSERT INTO mcp_servers(id,name,transport,launch_kind,lock_blob_id,config_hash,created_at,updated_at)
  VALUES(?,'tools','stdio','npm',?,lower(hex(zeroblob(32))),1,1)`,
    )
    .run(owner.id, blobId);
  t.db.write((tx) => u.deps.blobs.removeRef(tx, blobId, owner));
  await service.reconcile();
  expect(u.deps.blobs.info(blobId)?.refs).toBe(1);
  for (const caller of [desktop, device])
    await expect(
      service.blobs.read({ blobId, offset: 0, length: 32 }, caller),
    ).rejects.toMatchObject({ code: 'blob.forbidden' });
  t.db.conn.prepare('UPDATE mcp_servers SET lock_blob_id=NULL WHERE id=?').run(owner.id);
  await service.reconcile();
  expect(u.deps.blobs.info(blobId)?.refs).toBe(0);
});
