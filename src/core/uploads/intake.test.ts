import { mkdir, symlink, link, readFile, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, afterEach, expect, it } from 'vitest';
import { migratedTestDb, type MigratedTestDb } from '../db/testing';
import { KodaError } from '../kernel';
import { desktop, device, hashOf, testUpload } from './test-upload';
import { DAY, HOUR } from './receipts';

let t: MigratedTestDb;
let u: ReturnType<typeof testUpload>;
beforeEach(() => {
  t = migratedTestDb();
  u = testUpload(t);
});
afterEach(async () => {
  await u.close();
  t.close();
});

it('resumes exact byte offsets across boot, serializes appends and verifies the final hash', async () => {
  const bytes = Buffer.from('hello');
  const sha256 = hashOf(bytes);
  const {
    value: { uploadId },
  } = await u.api.uploads.begin({ name: 'text', size: bytes.length, sha256 }, device);
  const chunk = { uploadId, bytes: bytes.subarray(0, 2).toString('base64'), offset: 0 };
  const pair = await Promise.allSettled([
    u.api.uploads.append(chunk, device),
    u.api.uploads.append(chunk, device),
  ]);
  expect(pair.map((p) => p.status)).toEqual(['fulfilled', 'rejected']);
  expect(pair[1]).toMatchObject({ reason: { code: 'upload.offset_mismatch' } });
  expect(u.reserved()).toBe(5);
  await u.restart();
  expect(u.reserved()).toBe(5);
  const tail = { uploadId, offset: 2, bytes: bytes.subarray(2).toString('base64') };
  await expect(u.api.uploads.append(tail, desktop)).rejects.toMatchObject({
    code: 'upload.not_found',
  });
  await u.api.uploads.append(tail, device);
  const { value } = await u.api.uploads.commit({ uploadId, sha256 }, device);
  expect(value).toMatchObject({
    uploadId,
    sizeBytes: 5,
    blobId: 'blb_' + sha256,
    mime: 'text/plain',
  });
  expect(u.reserved()).toBe(0);
  await expect(u.api.uploads.commit({ uploadId, sha256 }, device)).rejects.toMatchObject({
    code: 'upload.expired',
  });
  expect(await readdir(join(t.dir, 'blobs', 'uploads'))).toEqual([]);
});
it('restricts each owner to 20 pending receipts, extending only a live append', async () => {
  for (let index = 0; index < 20; index++)
    await u.api.uploads.begin({ name: 'a', size: 1 }, device);
  await expect(u.api.uploads.begin({ name: 'b', size: 1 }, device)).rejects.toMatchObject({
    code: 'upload.quota',
  });
  const {
    value: { uploadId },
  } = await u.api.uploads.begin({ name: 'c', size: 1 }, desktop);
  t.clock.advance(HOUR - 1);
  await u.api.uploads.append({ uploadId, offset: 0, bytes: 'Yw==' }, desktop);
  t.clock.advance(1);
  await u.api.expire();
  expect(u.reserved()).toBe(1);
  const { value } = await u.api.uploads.commit(
    { uploadId, sha256: hashOf(Buffer.from('c')) },
    desktop,
  );
  t.clock.advance(DAY);
  expect(() => u.api.claims.inspect('local-desktop', uploadId)).toThrowError(
    expect.objectContaining({ code: 'upload.expired' }),
  );
  await u.api.expire();
  expect(u.deps.blobs.info(value.blobId)?.refs).toBe(0);
});
it('discards bytes on a bad declared or committed hash and cancellation cannot cross principals', async () => {
  const bytes = Buffer.from('x');
  for (const early of [true, false]) {
    const {
      value: { uploadId },
    } = await u.api.uploads.begin(
      { name: 'a', size: 1, ...(early ? { sha256: '0'.repeat(64) } : {}) },
      device,
    );
    await u.api.uploads.cancel({ uploadId }, desktop);
    await u.api.uploads.append({ uploadId, offset: 0, bytes: bytes.toString('base64') }, device);
    await expect(
      u.api.uploads.commit({ uploadId, sha256: early ? hashOf(bytes) : '0'.repeat(64) }, device),
    ).rejects.toMatchObject({ code: 'upload.hash_mismatch' });
  }
  expect(t.db.conn.prepare('SELECT count(*) FROM uploads_pending').pluck().get()).toBe(0);
  expect(u.reserved()).toBe(0);
});
it('binds a single-use receipt to its principal and rolls its transfer back with the owning write', async () => {
  const { uploadId, blobId } = await u.put(Buffer.from('x'));
  const claim = () =>
    t.db.write((tx) =>
      u.api.claims.claim(tx, 'local-desktop', uploadId, { kind: 'knowledge_item', id: 'item' }),
    );
  expect(() => u.api.claims.inspect(device.principal, uploadId)).toThrow();
  expect(() =>
    t.db.write((tx) => {
      u.api.claims.claim(tx, 'local-desktop', uploadId, { kind: 'knowledge_item', id: 'item' });
      throw new Error('rollback');
    }),
  ).toThrow('rollback');
  expect(claim()).toMatchObject({ blobId });
  expect(claim).toThrow();
  expect(u.deps.blobs.info(blobId)?.refs).toBe(1);
});
it('L14 AC 4, 17 rejects 101 MB and exhausted workspace quota before writing anything', async () => {
  await expect(
    u.api.uploads.begin({ name: 'x', size: 101_000_000 }, desktop),
  ).rejects.toMatchObject({ code: 'upload.too_large' });
  u.deps.quota.reserveWorkspace = () => {
    throw new KodaError('upload.quota');
  };
  await expect(u.api.uploads.begin({ name: 'x', size: 1 }, desktop)).rejects.toMatchObject({
    code: 'upload.quota',
  });
  expect(t.db.conn.prepare('SELECT count(*) FROM uploads_pending').pluck().get()).toBe(0);
});
it('L14 AC 5 redeems a grant once, rejects forged tokens and refuses hard links', async () => {
  const path = join(t.dir, 'selection.txt');
  await writeFile(path, 'chosen');
  const token = 'a'.repeat(22);
  const read = () => u.api.uploads.fromPaths({ grants: [token] }, desktop);
  await expect(read()).rejects.toMatchObject({ code: 'upload.grant_invalid' });
  u.selections.set(token, path);
  expect((await read()).value[0]).toMatchObject({ name: 'selection.txt', sizeBytes: 6 });
  await expect(read()).rejects.toMatchObject({ code: 'upload.grant_invalid' });
  await link(path, join(t.dir, 'other'));
  u.selections.set(token, path);
  await expect(read()).rejects.toMatchObject({ code: 'upload.grant_invalid' });
  expect((await readFile(path)).toString()).toBe('chosen');
});

it('rejects redirected staging before creating files', async () => {
  const dest = join(t.dir, 'outside');
  await mkdir(dest);
  await symlink(dest, join(t.dir, 'blobs', 'uploads'), 'junction');
  await expect(u.api.uploads.begin({ size: 1, name: 'a' }, desktop)).rejects.toMatchObject({
    code: 'upload.grant_invalid',
  });
  expect(await readdir(dest)).toEqual([]);
  expect(u.reserved()).toBe(0);
});
it('cleans unowned parts on restart without interpreting a stored path', async () => {
  const {
    value: { uploadId },
  } = await u.api.uploads.begin({ size: 1, name: 'a' }, desktop);
  const other = join(t.dir, 'outside');
  await writeFile(other, 'untouched');
  t.db.conn.prepare('UPDATE uploads_pending SET temp_path=? WHERE id=?').run(other, uploadId);
  const orphan = join(t.dir, 'blobs', 'uploads', t.ids.next('upl'));
  await writeFile(orphan, 'partial');
  await u.restart();
  await expect(readFile(orphan)).rejects.toMatchObject({ code: 'ENOENT' });
  await u.api.uploads.cancel({ uploadId }, desktop);
  expect((await readFile(other)).toString()).toBe('untouched');
});
it('preserves partially written bytes if resuming boot has no quota, then rechecks on retry', async () => {
  const {
    value: { uploadId },
  } = await u.api.uploads.begin({ name: 'test.txt', size: 2 }, desktop);
  await u.api.uploads.append({ uploadId, offset: 0, bytes: 'YQ==' }, desktop);
  const reserve = u.deps.quota.reserveWorkspace;
  u.deps.quota.reserveWorkspace = () => {
    throw new KodaError('upload.quota');
  };
  await u.restart();
  const tail = { uploadId, offset: 1, bytes: 'Yg==' };
  await expect(u.api.uploads.append(tail, desktop)).rejects.toMatchObject({ code: 'upload.quota' });
  u.deps.quota.reserveWorkspace = reserve;
  await u.api.uploads.append(tail, desktop);
  expect(
    (await u.api.uploads.commit({ uploadId, sha256: hashOf(Buffer.from('ab')) }, desktop)).value,
  ).toMatchObject({ sizeBytes: 2 });
});

it('rejects a byte count over the receipt, recovers a torn append and removes a cancelled part', async () => {
  const {
    value: { uploadId },
  } = await u.api.uploads.begin({ name: 'test.txt', size: 2 }, desktop);
  await expect(
    u.api.uploads.append({ uploadId, bytes: 'YWJj', offset: 0 }, desktop),
  ).rejects.toMatchObject({ code: 'upload.too_large' });
  await u.api.uploads.append({ uploadId, bytes: 'YQ==', offset: 0 }, desktop);
  const path = join(t.dir, 'blobs', 'uploads', uploadId);
  await writeFile(path, 'ax');
  await u.api.uploads.append({ uploadId, offset: 1, bytes: 'Yg==' }, desktop);
  expect((await readFile(path)).toString()).toBe('ab');
  await u.api.uploads.cancel({ uploadId }, desktop);
  await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(u.reserved()).toBe(0);
});
