import { writeFile, truncate } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeAll, afterAll, it, expect } from 'vitest';
import sharp from 'sharp';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { testUpload, desktop } from './test-upload';
import { accessible } from './test-message';
import { createBlobAccess } from './blobs';

let t: MigratedTestDb;
let u: ReturnType<typeof testUpload>;
let access: ReturnType<typeof createBlobAccess>;
let photo: string;
const grant = 'x'.repeat(22);

// Warm-up and source creation stay outside the measured operations in the verbose test report.
beforeAll(async () => {
  t = migratedTestDb();
  u = testUpload(t);
  const path = join(t.dir, 'report.bin');
  await writeFile(path, '');
  await truncate(path, 20_000_000);
  u.selections.set(grant, path);
  access = createBlobAccess(u.deps, accessible);
  const jpeg = await sharp({
    create: { width: 4000, height: 3000, channels: 3, background: 'white' },
  })
    .jpeg()
    .toBuffer();
  photo = (await u.put(jpeg, 'test.jpg')).blobId;
});
afterAll(async () => {
  await u.close();
  t.close();
});

it('L14 §8 attaches a 20 MB file by grant', async () => {
  const { value } = await u.api.uploads.fromPaths({ grants: [grant] }, desktop);
  expect(value).toMatchObject([{ sizeBytes: 20_000_000, mime: 'application/octet-stream' }]);
});
it('L14 §8 creates the first model image for a 12 MP photo', async () => {
  const id = await access.derivatives.image(photo, 'model-image', () =>
    access.authorize(desktop.principal, photo),
  );
  expect(u.deps.blobs.info(id)).toMatchObject({ mime: 'image/jpeg', refs: 1 });
});
it('L14 §8 resolves the cold thumbnail', async () => {
  const item = await access.resolve({ id: photo, derivative: 'thumbnail' });
  expect(item?.mime).toBe('image/jpeg');
});
it('L14 §8 resolves the cached thumbnail', async () => {
  const item = await access.resolve({ id: photo, derivative: 'thumbnail' });
  expect(item?.mime).toBe('image/jpeg');
});
