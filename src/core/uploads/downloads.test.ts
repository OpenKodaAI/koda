import { Readable } from 'node:stream';
import { afterEach, beforeEach, it, expect } from 'vitest';
import { sanitizeUploads } from './receipts';
import { migratedTestDb, seedSession, type MigratedTestDb } from '../db/testing';
import { testUpload, device, desktop, hashOf } from './test-upload';
import { createBlobAccess } from './blobs';

let t: MigratedTestDb;
let u: ReturnType<typeof testUpload>;
let service: ReturnType<typeof createBlobAccess>;
let visible: boolean;

beforeEach(() => {
  t = migratedTestDb();
  u = testUpload(t);
  visible = false;
  service = restored();
});
afterEach(async () => {
  await u.close();
  t.close();
});

function restored() {
  return createBlobAccess(u.deps, {
    conversation: () => false,
    agent: () => visible,
    skill: () => false,
    template: () => false,
  });
}

function fixture() {
  const { agentId } = seedSession(t.db, t.ids);
  const artifactId = t.ids.next('art');
  const size = 3;
  const hash = hashOf(Buffer.from('abc'));
  t.db.conn
    .prepare(
      `insert into artifacts(id,agent_id,title,path,type,kind,source,extension,size_bytes,content_hash,mtime_ms,state_changed_at,created_at,updated_at)
 values(?,?,'note','/note','code','code','plain','txt',3,?,0,0,0,0)`,
    )
    .run(artifactId, agentId, hash);
  t.db.conn
    .prepare(
      `insert into artifact_versions(artifact_id,version,blob_id,size_bytes,content_hash,author,created_at)
 values(?,1,NULL,3,?,'user',0)`,
    )
    .run(artifactId, hash);
  visible = true;
  const make = () =>
    service.download({
      artifactId,
      version: 1,
      principal: device.principal,
      source: Readable.from(Buffer.from('abc')),
      hash,
      size,
      mime: 'text/plain',
    });
  return { make };
}

it('L14 AC 22: a device download rechecks the live version, agent, device and deadline without retaining a version', async () => {
  const { make } = fixture();
  const blobId = await make();
  const read = (caller = device) => service.blobs.read({ blobId, offset: 0, length: 3 }, caller);
  await expect(read()).resolves.toMatchObject({ bytes: 'YWJj' });
  await expect(read({ ...device, principal: 'device:other' })).rejects.toMatchObject({
    code: 'blob.forbidden',
  });
  await expect(read(desktop)).rejects.toMatchObject({ code: 'blob.forbidden' });
  visible = false;
  await expect(read()).rejects.toMatchObject({ code: 'blob.forbidden' });
  visible = true;
  t.db.conn.prepare('update artifacts set current_version=2').run();
  await expect(read()).rejects.toMatchObject({ code: 'blob.forbidden' });
  await expect(make()).rejects.toMatchObject({ code: 'artifact.no_version_copy' });
  t.db.conn.prepare('update artifacts set current_version=1').run();
  t.clock.advance(600000);
  await expect(read()).rejects.toMatchObject({ code: 'blob.forbidden' });
  await service.expire();
  expect(u.deps.blobs.info(blobId)?.refs).toBe(0);
  expect(t.db.conn.prepare('select blob_id from artifact_versions').pluck().get()).toBeNull();
});

it('does not restore temporary file access at a new boot or preserve its owner in an export', async () => {
  const { make } = fixture();
  const blobId = await make();
  const reboot = restored();
  await expect(reboot.blobs.url({ blobId }, device)).rejects.toMatchObject({
    code: 'blob.forbidden',
  });
  await reboot.expire();
  expect(u.deps.blobs.info(blobId)?.refs).toBe(0);
  await make();
  t.db.write((tx) => sanitizeUploads(tx.conn));
  expect(u.deps.blobs.info(blobId)?.refs).toBe(0);
});

it('discards the ref if a file disappears while it streams', async () => {
  const { make } = fixture();
  const put = u.deps.blobs.put;
  u.deps.blobs.put = (...args) => {
    t.db.conn.prepare("update artifacts set state='missing'").run();
    return put(...args);
  };
  await expect(make()).rejects.toMatchObject({ code: 'artifact.no_version_copy' });
  expect(
    t.db.conn
      .prepare("select count(*) from blob_refs where owner_kind='artifact_download'")
      .pluck()
      .get(),
  ).toBe(0);
});
