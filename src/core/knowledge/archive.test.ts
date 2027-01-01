import { it, expect } from 'vitest';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { tempDir, testKernel } from '../kernel/testing';
import { writeZip } from '../storage';
import { unpack } from './archive';
import { createIngestWorker } from './worker';
it('L13 AC 27: rejects uploaded traversal and excessive expansion before writing member files', async ({
  onTestFinished,
}) => {
  const t = tempDir(),
    worker = createIngestWorker(testKernel().clock);
  onTestFinished(async () => {
    await worker.close();
    t.cleanup();
  });
  const path = join(t.path, 'safe.zip');
  await writeZip(path, [{ name: 'name', bytes: Buffer.alloc(200) }]);
  const bytes = await readFile(path);
  const signal = new AbortController().signal;
  const bad = Buffer.from(bytes);
  bad.write('../x', bad.indexOf('name'));
  bad.write('../x', bad.lastIndexOf('name'));
  await expect(unpack(worker, bad, 'application/zip', signal)).rejects.toMatchObject({
    code: 'import.unsafe_path',
  });
  const inflated = Buffer.from(bytes);
  inflated.writeUInt32LE(1, inflated.indexOf(Buffer.from('504b0102', 'hex')) + 20);
  await expect(unpack(worker, inflated, 'application/zip', signal)).rejects.toMatchObject({
    code: 'import.too_large',
  });
});
