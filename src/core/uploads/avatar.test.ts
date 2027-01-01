import sharp from 'sharp';
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { testUpload, device, desktop } from './test-upload';
import { createAvatar } from './avatar';
import { blobUrl } from './blobs';

let t: MigratedTestDb;
let u: ReturnType<typeof testUpload>;
let avatar: ReturnType<typeof createAvatar>;
const changed = vi.fn();
function current() {
  const raw = t.db.conn
    .prepare("select avatar_blob from profile where id='usr_local'")
    .pluck()
    .get();
  return typeof raw === 'string' ? raw : null;
}
beforeEach(() => {
  t = migratedTestDb();
  u = testUpload(t);
  t.db.conn.prepare("insert into profile(name,created_at,updated_at) values('Ada',1,1)").run();
  changed.mockClear();
  avatar = createAvatar(u.deps, u.api.claims, {
    async profile() {
      const id = current();
      return {
        id: 'usr_local',
        name: 'Ada',
        email: null,
        initials: 'AD',
        ...(id ? { avatarUrl: blobUrl(id) } : {}),
      };
    },
    changed,
  });
});
afterEach(async () => {
  await u.close();
  t.close();
});

it('L26 AC 26 replaces and clears the metadata-free square PNG in the profile transaction', async () => {
  const photo = await sharp({
    create: { width: 1500, height: 1000, channels: 3, background: 'red' },
  })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
  const { uploadId, blobId } = await u.put(photo, 'avatar.jpg');
  const initial = await avatar.profile.setAvatar({ uploadId }, desktop);
  const first = current()!;
  expect(initial.value.avatarUrl).toBe(blobUrl(first));
  expect(initial.changeSeq).toBe(t.feed.head());
  const info = await sharp(u.deps.blobs.pathOf(first)).metadata();
  expect(info).toMatchObject({ width: 512, height: 512, format: 'png' });
  expect(info.exif).toBeUndefined();
  expect(info.icc).toBeUndefined();
  expect(u.deps.blobs.info(first)?.sizeBytes).toBeLessThanOrEqual(1_000_000);
  expect(u.deps.blobs.info(blobId)?.refs).toBe(0);
  const another = await u.put(await sharp(photo).negate().jpeg().toBuffer(), 'avatar.jpg');
  await avatar.profile.setAvatar({ uploadId: another.uploadId }, desktop);
  const second = current()!;
  expect(second).not.toBe(first);
  expect(u.deps.blobs.info(first)?.refs).toBe(0);
  expect(u.deps.blobs.info(second)?.refs).toBe(1);
  const removed = await avatar.clearAvatar();
  expect(removed.value.avatarUrl).toBeUndefined();
  expect(current()).toBeNull();
  expect(u.deps.blobs.info(second)?.refs).toBe(0);
  expect(changed).toHaveBeenCalledTimes(3);
});
it('L26 AC 26 refuses a non-image and a remote caller without consuming the receipt', async () => {
  const { uploadId } = await u.put(Buffer.from('plain text'), 'fake.jpg');
  await expect(avatar.profile.setAvatar({ uploadId }, device)).rejects.toMatchObject({
    code: 'rpc.forbidden',
  });
  await expect(avatar.profile.setAvatar({ uploadId }, desktop)).rejects.toMatchObject({
    code: 'profile.avatar_invalid',
  });
  expect(u.api.claims.inspect(desktop.principal, uploadId).mime).toBe('text/plain');
  expect(changed).not.toHaveBeenCalled();
});
