import { createHash } from 'node:crypto';
import { link, mkdir, rename, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { ArtifactFiles } from '../../artifacts';
import { tempDir, testKernel } from '../../kernel/testing';
import { blobPath, storageLayout } from '../../storage';
import { contentFiles } from './content-files';

let dir: ReturnType<typeof tempDir>;
let dataDir: string, root: string;
let files: ReturnType<typeof contentFiles>;
let review: ReturnType<ArtifactFiles['review']>;
let denied: string[];
beforeEach(async () => {
  dir = tempDir();
  dataDir = join(dir.path, 'data');
  root = join(dir.path, 'out');
  denied = [dataDir];
  review = 'allow';
  await mkdir(root);
  await mkdir(dataDir);
  files = contentFiles({
    dataDir,
    platform: process.platform,
    denylist: () => denied,
    review: () => review,
  });
});
afterEach(() => dir.cleanup());

it('L14 AC 17: the real upload adapter grants writes only to upload staging and reads immutable content', async () => {
  const { ids } = testKernel();
  const layout = storageLayout(dataDir);
  const uploads = join(layout.blobs, 'uploads');
  const staged = join(uploads, ids.next('upl'));
  const blob = blobPath(layout, 'a'.repeat(64));
  await mkdir(uploads, { recursive: true });
  await mkdir(dirname(blob), { recursive: true });
  await writeFile(blob, 'blob');
  await files.upload.withUploadDir(uploads, (ref) =>
    writeFile(join(ref, staged.slice(uploads.length + 1)), 'part'),
  );
  const file = await files.upload.openFile(staged, true);
  try {
    await file.fh.write('piece', 0);
  } finally {
    await file.fh.close();
  }
  const stored = await files.upload.openFile(blob, false);
  try {
    expect(await stored.fh.readFile('utf8')).toBe('blob');
  } finally {
    await stored.fh.close();
  }
  await expect(files.upload.openFile(blob, true)).rejects.toMatchObject({
    code: 'guardrail.scope_race',
  });
  await expect(files.upload.withUploadDir(dir.path, async () => {})).rejects.toMatchObject({
    code: 'guardrail.scope_race',
  });
  expect(() => files.verifySource(blob)).toThrow();
});

it('L14 AC 11: private preview storage cannot authorize unrelated Core files', async () => {
  const { ids } = testKernel();
  const cache = join(dataDir, 'cache', 'agents', ids.next('agt'), 'previews');
  const path = join(cache, 'note.json');
  await mkdir(cache, { recursive: true });
  await writeFile(path, 'preview');
  const file = await files.artifacts.openFile(dataDir, path, 'read');
  await file.fh.close();
  const other = join(dataDir, 'koda.db');
  await writeFile(other, 'unrelated');
  await expect(files.artifacts.openFile(dataDir, other, 'read')).rejects.toMatchObject({
    code: 'guardrail.scope_race',
  });
  await expect(files.artifacts.openFile(root, other, 'read')).rejects.toMatchObject({
    code: 'guardrail.scope_race',
  });
  await expect(files.upload.openFile(other, false)).rejects.toMatchObject({
    code: 'guardrail.denylisted_path',
  });
});

it('L14 AC 17: policy and approved fingerprint are live on each open', async () => {
  const file = join(root, 'instructions.md');
  await writeFile(file, 'hello');
  review = 'deny';
  await expect(files.upload.openFile(file, false)).rejects.toMatchObject({
    code: 'guardrail.denied',
  });
  review = { fingerprint: createHash('sha256').update('hello').digest('hex') };
  const picked = await files.upload.openFile(file, false);
  await picked.fh.close();
  await writeFile(file, 'other');
  await expect(files.artifacts.openFile(root, file, 'read')).rejects.toMatchObject({
    code: 'guardrail.denied',
  });
  review = 'allow';
  denied.push(root);
  expect(files.allowed(file)).toBe(false);
  await expect(files.upload.openFile(file, false)).rejects.toMatchObject({
    code: 'guardrail.denylisted_path',
  });
});

it('L14 AC 12: refuses a swapped parent directory at publication', async () => {
  const child = join(root, 'before');
  await mkdir(child);
  await files.artifacts.withDirectory(root, child, 'write', async (_v, recheck) => {
    await recheck();
    await rename(child, join(root, 'moved'));
    await mkdir(child);
    await expect(recheck()).rejects.toMatchObject({ code: 'guardrail.scope_race' });
  });
});

it('L14 AC 17: symlinks and hard links are refused for both file owners', async () => {
  const path = join(root, 'a');
  await writeFile(path, 'note');
  const other = join(root, 'link');
  await link(path, other);
  await expect(files.upload.openFile(other, false)).rejects.toMatchObject({
    code: 'guardrail.scope_race',
  });
  await expect(files.artifacts.openFile(root, path, 'read')).rejects.toMatchObject({
    code: 'guardrail.scope_race',
  });
  const alias = join(dir.path, 'alias');
  await symlink(root, alias, 'junction');
  await writeFile(join(root, 'b'), 'ok');
  await expect(files.upload.openFile(join(alias, 'b'), false)).rejects.toThrow();
});
