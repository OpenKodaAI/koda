import { addVoiceFixture, createHarness } from '../../data/test-harness';
import { uploadBytes } from '../../transfers';
import { expect, it } from 'vitest';
import { createMockCore, mockUlid } from '..';
import { fileUpload, installCrypto } from './test-files';
installCrypto();

const SHA = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const fixture = () => createMockCore({ params: new URLSearchParams('live=off&seed=empty') });
it('L14 AC 5: a picker grant cannot cross windows or be reused, and partial batches release their blobs', async () => {
  const core = fixture();
  const { app, uploads, storage } = core.client;
  core.state.files.offer({ name: 'sample.md', bytes: new TextEncoder().encode('abc') });
  const {
    value: { grants },
  } = await app.pickGrants({ kind: 'file' });
  expect(grants).toHaveLength(1);
  await expect(core.connect().uploads.fromPaths({ grants })).rejects.toMatchObject({
    code: 'upload.grant_invalid',
  });
  const { value } = await uploads.fromPaths({ grants });
  expect(value[0]).toMatchObject({
    name: 'sample.md',
    mime: 'text/markdown',
    blobId: 'blb_' + SHA,
    sizeBytes: 3,
  });
  await expect(uploads.fromPaths({ grants })).rejects.toMatchObject({
    code: 'upload.grant_invalid',
  });
  core.state.files.offer({ name: 'other.txt', bytes: new TextEncoder().encode('not the same') });
  const second = await app.pickGrants({ kind: 'file' });
  await expect(
    uploads.fromPaths({ grants: [...second.value.grants, ...grants] }),
  ).rejects.toMatchObject({ code: 'upload.grant_invalid' });
  expect(await storage.stats({})).toMatchObject({ blobCount: 1, blobsBytes: 3 });
  core.dispose();
});

it('accepts only the durable offset, retries after interruption and reads bounded bytes with live ownership', async () => {
  const core = fixture();
  const { uploads, blobs } = core.client;
  const input = { name: 'sample.txt', size: 3, sha256: SHA, idempotencyKey: mockUlid(777) };
  const begin = await uploads.begin(input);
  expect(await uploads.begin(input)).toEqual(begin);
  await expect(uploads.begin({ ...input, size: 4 })).rejects.toMatchObject({
    code: 'idempotency.conflict',
  });
  const { uploadId } = begin.value;
  const part = { uploadId, offset: 0, bytes: 'YQ==', idempotencyKey: mockUlid(778) };
  await uploads.append(part);
  await expect(uploads.append(part)).rejects.toMatchObject({ code: 'upload.offset_mismatch' });
  await expect(uploads.commit({ uploadId, sha256: SHA })).rejects.toMatchObject({
    code: 'upload.offset_mismatch',
  });
  await uploads.append({ uploadId, offset: 1, bytes: 'YmM=' });
  const {
    value: { blobId },
  } = await uploads.commit({ uploadId, sha256: SHA });
  expect((await blobs.url({ blobId })).url).toBe('koda-blob://blb_' + SHA);
  expect(await blobs.read({ blobId, offset: 1, length: 64 })).toEqual({
    bytes: 'YmM=',
    totalBytes: 3,
    mime: 'text/plain',
  });
  await expect(blobs.read({ blobId, offset: 3, length: 1 })).rejects.toMatchObject({
    code: 'blob.range_invalid',
  });
  await uploads.cancel({ uploadId });
  await expect(blobs.read({ blobId, offset: 0, length: 1 })).rejects.toMatchObject({
    code: 'blob.not_found',
  });
  core.dispose();
});

it('discards a mismatched hash and preserves both uploads and the profile on failed avatar validation', async () => {
  const core = fixture();
  const { uploads, profile } = core.client;
  const {
    value: { uploadId },
  } = await uploads.begin({ name: 'one', size: 0 });
  await expect(uploads.commit({ uploadId, sha256: SHA })).rejects.toMatchObject({
    code: 'upload.hash_mismatch',
  });
  await expect(uploads.commit({ uploadId, sha256: SHA })).rejects.toMatchObject({
    code: 'upload.not_found',
  });
  const text = await fileUpload(core, 'wrong.png', 'abc');
  expect(text.flags.extension_mismatch).toBe(true);
  await expect(profile.setAvatar({ uploadId: text.uploadId })).rejects.toMatchObject({
    code: 'profile.avatar_invalid',
  });
  const image = await fileUpload(
    core,
    'image.png',
    Uint8Array.from(
      atob(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      ),
      (x) => x.charCodeAt(0),
    ),
  );
  const { value } = await profile.setAvatar({ uploadId: image.uploadId });
  expect(value.avatarUrl).toContain(image.blobId);
  await profile.clearAvatar({});
  expect((await profile.get({})).avatarUrl).toBeUndefined();
  expect((await core.client.storage.stats({})).blobCount).toBe(1);
  core.dispose();
});

it('L14 §5.5: keeps unknown duration missing and measures only the offered recording', async () => {
  const h = createHarness({ target: 'web' });
  await h.layer.connection.whenReady();
  const bytes = new Uint8Array([26, 69, 223, 163, 1]);
  await addVoiceFixture(h, {
    bytes,
    durationMs: 1150,
    transcript: 'Sample words',
    spoken: 'Local only',
  });
  const file = await uploadBytes(h.layer, { name: 'memo.webm', bytes });
  expect(file.durationMs).toBe(1150);
  const other = await uploadBytes(h.layer, {
    name: 'memo.webm',
    bytes: new Uint8Array([...bytes, 3]),
  });
  expect(other.durationMs).toBeUndefined();
  await expect(h.client.voice.transcribe({ upload: other })).rejects.toMatchObject({
    code: 'voice.unavailable',
  });
  await expect(h.client.voice.transcribe({ upload: file })).resolves.toMatchObject({
    value: { text: 'Sample words' },
  });
  h.layer.dispose();
  h.core.dispose();
});
