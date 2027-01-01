import { afterEach, expect, it, vi } from 'vitest';
import { BlobAccess } from './transfer-urls';
import { KodaError } from '@koda/contracts/errors';
import { createHarness, wrapClient, type Harness } from './data/test-harness';
import { installCrypto } from './mock-core/context/test-files';
import {
  createUpload,
  uploadBytes,
  pickGrants,
  uploadGrants,
  readBlob,
  resolveBlobUrl,
} from './transfers';
installCrypto();
let h: Harness;
afterEach(() => {
  h?.layer.dispose();
  h?.core.dispose();
});
const input = (length: number) => ({ name: 'report.txt', bytes: new Uint8Array(length).fill(65) });

it('resumes after a failed part only on an explicit retry from the confirmed offset', async () => {
  let attempt = 0;
  h = createHarness({
    target: 'web',
    client: (core) =>
      wrapClient(core.client, (path, call) =>
        path === 'uploads.append'
          ? async (data) => {
              if (++attempt === 2) throw new KodaError('core.unavailable');
              return call(data);
            }
          : call,
      ),
  });
  const progress: number[] = [];
  const upload = createUpload(h.layer, input(1048577), { onProgress: (n) => progress.push(n) });
  await expect(upload.run()).rejects.toMatchObject({ code: 'core.unavailable' });
  expect(attempt).toBe(2);
  const ref = await upload.run();
  expect(ref.sizeBytes).toBe(1048577);
  expect(progress).toContain(1048576);
  expect(progress.at(-1)).toBe(1048577);
  expect(h.callsTo('uploads.begin')).toHaveLength(1);
  expect(h.callsTo('uploads.append').map((x) => (x.input as { offset: number }).offset)).toEqual([
    0, 1048576,
  ]);
  expect(h.callsTo('uploads.append').every((c) => !('idempotencyKey' in (c.input as object)))).toBe(
    true,
  );
});

it('cancels staged bytes before commit and uses grants instead of file paths', async () => {
  h = createHarness();
  const controller = new AbortController();
  await expect(
    uploadBytes(h.layer, input(16), {
      signal: controller.signal,
      onProgress: (n) => {
        if (n > 0) controller.abort();
      },
    }),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(h.callsTo('uploads.commit')).toHaveLength(0);
  expect(h.callsTo('uploads.cancel')).toHaveLength(1);
  h.core.state.files.offer(input(3));
  const grants = await pickGrants(h.layer, { kind: 'file' });
  const [ref] = await uploadGrants(h.layer, grants);
  expect(ref).toMatchObject({ sizeBytes: 3 });
  const handle = await resolveBlobUrl(h.layer, { blobId: ref!.blobId });
  expect(handle.url).toBe('koda-blob://' + ref!.blobId);
  handle.revoke();
  expect(h.callsTo('blobs.read')).toHaveLength(0);
});

it('L30 AC 27: reads 600 KiB in three bounded chunks and releases the URL at disposal', async () => {
  h = createHarness({ target: 'pwa' });
  await h.layer.connection.whenReady();
  const ref = await uploadBytes(h.layer, input(600 * 1024));
  const create = vi.fn(() => 'blob:fixture'),
    revoke = vi.fn();
  Object.defineProperties(URL, {
    createObjectURL: { configurable: true, value: create },
    revokeObjectURL: { configurable: true, value: revoke },
  });
  const handle = await resolveBlobUrl(h.layer, { blobId: ref.blobId });
  expect(handle.url).toBe('blob:fixture');
  expect(h.callsTo('blobs.read')).toHaveLength(3);
  expect(create.mock.calls).toHaveLength(1);
  expect((await resolveBlobUrl(h.layer, { blobId: ref.blobId })).url).toBe(handle.url);
  expect(h.callsTo('blobs.read')).toHaveLength(3);
  handle.revoke();
  h.layer.dispose();
  expect(revoke).toHaveBeenCalledWith('blob:fixture');
});
it('drops a late direct read if access was revoked while waiting for bytes', async () => {
  let release!: () => void;
  const paused = new Promise<void>((resolve) => {
    release = resolve;
  });
  let ready!: () => void;
  const requested = new Promise<void>((resolve) => {
    ready = resolve;
  });
  h = createHarness({
    target: 'pwa',
    client: (core) =>
      wrapClient(core.client, (path, call) =>
        path === 'blobs.read'
          ? async (input) => {
              const out = await call(input);
              ready();
              await paused;
              return out;
            }
          : call,
      ),
  });
  const { blobId } = await uploadBytes(h.layer, input(3));
  const read = readBlob(h.layer, { blobId });
  await requested;
  h.layer.connection.setState('locked');
  release();
  await expect(read).rejects.toMatchObject({ code: 'blob.forbidden' });
});
it('does not return an invalidated receipt after removing a committed chip', async () => {
  h = createHarness();
  const upload = createUpload(h.layer, input(10));
  await upload.run();
  await upload.cancel();
  await expect(upload.run()).rejects.toMatchObject({ name: 'AbortError' });
  expect(h.callsTo('uploads.cancel')).toHaveLength(1);
});

it('aborts a queued read while offline, before reconnect or any RPC', async () => {
  h = createHarness({ target: 'pwa' });
  await h.layer.connection.whenReady();
  h.layer.connection.setState('reconnecting');
  const control = new AbortController();
  const read = readBlob(h.layer, { blobId: 'blb_' + 'a'.repeat(64) }, { signal: control.signal });
  await Promise.resolve();
  control.abort();
  const result = await Promise.race([
    read.catch((error: unknown) => error),
    new Promise<string>((resolve) => setTimeout(() => resolve('still waiting'), 50)),
  ]);
  expect(result).toMatchObject({ name: 'AbortError' });
  expect(h.callsTo('blobs.read')).toHaveLength(0);
});
it('rejects a response with no progress before a second read', async () => {
  h = createHarness({
    client: (core) =>
      wrapClient(core.client, (path, call) =>
        path === 'blobs.read'
          ? async () => ({ bytes: '', totalBytes: 1024, mime: 'text/plain' })
          : call,
      ),
  });
  await expect(readBlob(h.layer, { blobId: 'blb_' + 'a'.repeat(64) })).rejects.toMatchObject({
    code: 'blob.range_invalid',
  });
});

it('L30 AC 27: bounded URLs evict the least recently read and clear on device lock', async () => {
  h = createHarness({ target: 'pwa' });
  await h.layer.connection.whenReady();
  const revoke = vi.fn();
  let id = 0;
  Object.defineProperties(URL, {
    createObjectURL: { configurable: true, value: () => 'blob:test-' + ++id },
    revokeObjectURL: { configurable: true, value: revoke },
  });
  const pool = h.layer.blobAccess;
  const ten = new Blob([new ArrayBuffer(10 * 1024 * 1024)]);
  for (let i = 0; i < 6; i++) await pool.acquire(String(i), async () => ten);
  await pool.acquire('0', async () => ten);
  await pool.acquire('6', async () => ten);
  expect(revoke.mock.calls).toEqual([['blob:test-2']]);
  h.layer.connection.setState('locked');
  expect(revoke).toHaveBeenCalledTimes(7);
});

it('keeps at most two blob reads active in a window', async () => {
  const pool = new BlobAccess();
  let peak = 0,
    running = 0;
  await Promise.all(
    [1, 2, 3, 4].map(() =>
      pool.read(async () => {
        peak = Math.max(peak, ++running);
        await Promise.resolve();
        running--;
      }),
    ),
  );
  expect(peak).toBe(2);
});
