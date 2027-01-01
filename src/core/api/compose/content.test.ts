import { join } from 'node:path';
import { lstat, writeFile } from 'node:fs/promises';
import { it, expect } from 'vitest';
import { MAIN_TO_CORE_CALLS, exactDropIdentity } from '@koda/contracts/host-bridge';
import { tempDir } from '../../kernel/testing';
import { sha256Hex } from '../../workspace';
import {
  openTestCore,
  createInProcessClient,
  fakeHostBridge,
  fakeOsUser,
  testKeyWrapper,
} from '../testing';

it('L14 §3: an upload crosses the real router, worker, blob reader and host protocol', async ({
  onTestFinished,
}) => {
  const t = openTestCore();
  onTestFinished(() => t.close());
  t.core.markReady();
  const client = createInProcessClient(t.core);
  await expect(client.app.pickGrants({ kind: 'file' })).rejects.toMatchObject({
    code: 'core.no_host',
  });
  const body = Buffer.from('Production upload\n');
  const sha256 = sha256Hex(body);
  const { uploadId } = (
    await client.uploads.begin({ name: 'notes.txt', size: body.length, sha256 })
  ).value;
  const bytes = body.toString('base64');
  const chunk = await client.uploads.append({ uploadId, offset: 0, bytes });
  expect(chunk.value.received).toBe(body.length);
  const { blobId } = (await client.uploads.commit({ uploadId, sha256 })).value;
  expect(blobId).toBe('blb_' + sha256);
  expect(await client.blobs.url({ blobId })).toEqual({ url: 'koda-blob://' + blobId });
  expect(await client.blobs.read({ blobId, offset: 0, length: body.length })).toMatchObject({
    bytes,
    totalBytes: body.length,
  });
  expect(await t.core.hostCall('blobs.resolve', { id: blobId })).toMatchObject({
    size: body.length,
  });
  expect(await client.voice.capabilities({})).toMatchObject({ dictation: false, speech: false });
});

it('L03 §5.8: a live window can grant a drop and loses access on disconnect', async ({
  onTestFinished,
}) => {
  const root = tempDir();
  onTestFinished(() => root.cleanup());
  const file = join(root.path, 'hello.txt');
  await writeFile(file, 'Hello');
  const identity = exactDropIdentity(await lstat(file, { bigint: true }));
  const t = openTestCore({ flavour: 'desktop' }, undefined, {
    ports: {
      osUser: fakeOsUser({ homeDir: root.path }),
      hostBridge: fakeHostBridge({
        'os.pickFiles': () => ({ paths: [file] }),
        'os.pickFolder': () => ({ path: root.path }),
      }),
      keyWrapper: testKeyWrapper(),
    },
  });
  onTestFinished(() => t.close());
  t.core.markReady();
  const desktop = { clientId: 'win-1', principal: 'local-desktop', kind: 'desktop' } as const;
  const grant = () =>
    t.core.hostCall('paths.grant', {
      clientId: desktop.clientId,
      paths: [file],
      identities: [identity],
    });
  const invalid = { code: 'path.grant_invalid' };
  await expect(grant()).rejects.toMatchObject(invalid);
  t.core.recordClient('connected', desktop);
  const saved = await grant();
  expect(saved).toEqual({ tokens: [expect.any(String)] });
  const { tokens } = MAIN_TO_CORE_CALLS['paths.grant'].result.parse(saved);
  const client = createInProcessClient(t.core, desktop.principal, desktop.clientId);
  const selected = (await client.app.pickGrants({ kind: 'file' })).value;
  expect(selected.grants).toHaveLength(1);
  const files = await client.uploads.fromPaths(selected);
  expect(files.value).toMatchObject([{ name: 'hello.txt', sizeBytes: 5 }]);
  const folder = await client.app.pickGrants({ kind: 'directory' });
  expect(folder.value.grants).toHaveLength(1);
  const imported = await client.uploads.fromPaths({ grants: tokens });
  expect(imported.value).toMatchObject([
    { name: 'hello.txt', sizeBytes: 5, blobId: 'blb_' + sha256Hex(Buffer.from('Hello')) },
  ]);
  await expect(client.uploads.fromPaths({ grants: tokens })).rejects.toMatchObject({
    code: 'upload.grant_invalid',
  });
  t.core.recordClient('disconnected', desktop);
  await expect(grant()).rejects.toMatchObject(invalid);
});
