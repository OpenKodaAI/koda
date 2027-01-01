import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { blobResponse, parseBlobUrl } from './blob-protocol';

let root: string;
let path: string;
const bytes = Buffer.from('abcdefghij');
const hash = createHash('sha256').update(bytes).digest('hex');
const id = 'blb_' + hash;
const url = 'koda-blob://' + id;
const resolve = async () => ({ path, mime: 'video/mp4', size: bytes.length });

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'koda-blobs-')));
  const dir = join(root, 'blobs', 'sha256', hash.slice(0, 2), hash.slice(2, 4));
  await mkdir(dir, { recursive: true });
  path = join(dir, hash);
  await writeFile(path, bytes);
});
afterEach(async () => rm(root, { recursive: true, force: true }));

it('accepts exactly one display derivative parameter in either supported spelling', () => {
  expect(parseBlobUrl(url)).toEqual({ id });
  expect(parseBlobUrl(url + '/?d=thumbnail')).toEqual({ id, derivative: 'thumbnail' });
  expect(parseBlobUrl(url + '?derivative=display-image')).toEqual({
    id,
    derivative: 'display-image',
  });
  for (const invalid of [
    url + '/index.html',
    url + '?d=thumbnail&d=thumbnail',
    url + '?d=model-image',
    url + '?d=thumbnail&derivative=display-image',
    'koda-blob://bad',
    url + '?d=thumbnail#bad',
  ]) {
    expect(parseBlobUrl(invalid)).toBeNull();
  }
});

it('L03 `5.9: verifies the descriptor and honors byte ranges for authorized inline media', async () => {
  const response = await blobResponse(
    root,
    new Request(url, { headers: { Range: 'bytes=2-5' } }),
    resolve,
  );
  expect(response.status).toBe(206);
  expect(response.headers.get('Content-Range')).toBe('bytes 2-5/10');
  expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
  expect(response.headers.get('Content-Disposition')).toBe('inline');
  expect(await response.text()).toBe('cdef');
  for (const range of ['bytes=10-', 'bytes=1-0', 'bytes=1,2-3', 'bytes=-0']) {
    expect(
      (await blobResponse(root, new Request(url, { headers: { Range: range } }), resolve)).status,
    ).toBe(416);
  }
});

it('L03 §5.9, R5673: serves a picture when the data folder is behind a link', async () => {
  const moved = await realpath(await mkdtemp(join(tmpdir(), 'koda-moved-')));
  onTestFinished(() => rm(moved, { recursive: true, force: true }));
  const link = join(moved, 'Koda');
  await symlink(root, link, process.platform === 'win32' ? 'junction' : 'dir');
  // The Core takes the real name of the folder at its start and answers with it (L02 §5.1).
  const response = await blobResponse(link, new Request(url), resolve);
  expect(response.status).toBe(200);
  expect(await response.text()).toBe('abcdefghij');
});

it('L03 `5.9: refuses missing owners, aliases, replaced bytes and raw active image documents', async () => {
  const request = new Request(url);
  expect((await blobResponse(root, request, async () => null)).status).toBe(404);
  const as = async (mime: string) => ({ ...(await resolve()), mime });
  for (const mime of ['image/svg+xml', 'text/html']) {
    const response = await blobResponse(root, request, async () => as(mime));
    expect(response.headers.get('Content-Type')).toBe('application/octet-stream');
    expect(response.headers.get('Content-Disposition')).toBe('attachment');
    await response.arrayBuffer();
  }
  const image = vi.fn(async () => as('image/png'));
  const display = await blobResponse(root, request, image);
  expect(image).toHaveBeenCalledWith({ id, derivative: 'display-image' });
  await display.arrayBuffer();
  await writeFile(path, Buffer.alloc(bytes.length));
  expect((await blobResponse(root, request, resolve)).status).toBe(404);
  await writeFile(path, bytes);
  await link(path, join(root, 'alias'));
  expect((await blobResponse(root, request, resolve)).status).toBe(404);
  expect(
    (
      await blobResponse(root, request, async () => ({
        ...(await resolve()),
        path: join(root, 'unknown'),
      }))
    ).status,
  ).toBe(404);
});
