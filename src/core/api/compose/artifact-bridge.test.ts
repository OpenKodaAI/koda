import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { KodaError } from '../../kernel';
import { tempDir } from '../../kernel/testing';
import { blobPath, storageLayout } from '../../storage';
import { sha256Hex } from '../../workspace';
import { fakeHostBridge } from '../testing';
import { artifactBridge } from './artifact-bridge';
import { contentFiles } from './content-files';

let dir: ReturnType<typeof tempDir>;
beforeEach(() => {
  dir = tempDir();
});
afterEach(() => dir.cleanup());

async function setup() {
  const dataDir = join(dir.path, 'data');
  const path = join(dir.path, 'page.html');
  const bytes = Buffer.alloc(530417, 63);
  const hash = sha256Hex(bytes);
  const blob = blobPath(storageLayout(dataDir), hash);
  const folder = join(dir.path, 'downloads');
  const destination = join(folder, 'output.html');
  const pick = vi.fn(async (): Promise<{ path: string | null }> => ({ path: destination }));
  const check = vi.fn(() => {});
  const host = fakeHostBridge({
    'os.pickSave': pick,
    'os.confirm': ({ titleKey }) => ({ confirmed: titleKey === 'artifact.confirm.page.title' }),
    'os.openPath': () => ({ ok: true }),
    'os.showItemInFolder': () => ({ ok: true }),
    'os.trashItem': () => ({ ok: true }),
  });
  const deps = {
    files: contentFiles({
      dataDir,
      platform: process.platform,
      denylist: () => [dataDir],
      review: () => 'allow',
    }),
    token: () => 'unique',
    pathOf: () => blob,
    openUrl: vi.fn(async () => {}),
  };
  const bridge = artifactBridge({ ...deps, host });
  if (!bridge) throw new Error('Missing desktop bridge');
  await mkdir(folder);
  await mkdir(dirname(blob), { recursive: true });
  await writeFile(path, bytes);
  await writeFile(blob, bytes);
  await writeFile(destination, 'existing');
  return {
    host,
    deps,
    bridge,
    folder,
    destination,
    blob,
    pick,
    source: { path, hash, size: bytes.length, check },
  };
}
it('L14 §5.10: desktop save streams both current and versioned bytes to the approved destination', async () => {
  const { bridge, destination, blob, pick, source } = await setup();
  expect(await bridge.save('page.html', source)).toBe(destination);
  expect(pick).toHaveBeenCalledWith({ titleKey: 'artifact.save.title', defaultName: 'page.html' });
  expect(sha256Hex(await readFile(destination))).toBe(source.hash);
  await writeFile(source.path, 'overwritten');
  const { hash, size, check } = source;
  await bridge.save('page.html', { hash, size, check, blobId: 'blb_' + hash });
  expect((await readFile(destination)).equals(await readFile(blob))).toBe(true);
});
it('L14 §5.10: cancellation, revoked access and a same-size swap leave the old file intact', async () => {
  const { bridge, folder, destination, pick, source } = await setup();
  pick.mockResolvedValueOnce({ path: null });
  await expect(bridge.save('page.html', source)).rejects.toMatchObject({
    code: 'export.cancelled',
  });
  source.check
    .mockImplementationOnce(() => {})
    .mockImplementationOnce(() => {
      throw new KodaError('rpc.forbidden');
    });
  await expect(bridge.save('page.html', source)).rejects.toMatchObject({ code: 'rpc.forbidden' });
  pick.mockImplementationOnce(async () => {
    await writeFile(source.path, Buffer.alloc(source.size, 77));
    return { path: destination };
  });
  await expect(bridge.save('page.html', source)).rejects.toMatchObject({
    code: 'artifact.path_forbidden',
  });
  expect(await readFile(destination, 'utf8')).toBe('existing');
  expect(await readdir(folder)).toEqual(['output.html']);
});
it('L14 §5.10: desktop save checks the parent, the target and the denylist after selection', async () => {
  const { bridge, deps, blob, destination, folder, pick, source } = await setup();
  pick.mockResolvedValueOnce({ path: blob });
  await expect(bridge.save('page.html', source)).rejects.toBeInstanceOf(KodaError);
  const stream = async function* () {
    yield Buffer.from('first');
    await rename(destination, destination + '.old');
    await writeFile(destination, 'winner');
    yield Buffer.from('second');
  };
  await expect(
    deps.files.save(destination, stream(), deps.token, source.check),
  ).rejects.toBeInstanceOf(KodaError);
  expect(await readFile(destination, 'utf8')).toBe('winner');
  expect((await readdir(folder)).sort()).toEqual(['output.html', 'output.html.old']);
});
it('L14 §5.10: the native bridge is absent headless and distinguishes page and workbook confirmation', async () => {
  const {
    bridge,
    deps,
    host,
    source: { path },
  } = await setup();
  expect(artifactBridge(deps)).toBeNull();
  expect(await bridge.confirmPage(path)).toBe(true);
  expect(await bridge.confirmWorkbook(path)).toBe('cancel');
  await bridge.open(path);
  await bridge.reveal(path);
  await bridge.trash(path);
  expect(host.calls.map((c) => c.method)).toEqual([
    'os.confirm',
    'os.confirm',
    'os.openPath',
    'os.showItemInFolder',
    'os.trashItem',
  ]);
  await bridge.openUrl('https://example.invalid/file');
  expect(deps.openUrl).toHaveBeenCalledWith('https://example.invalid/file');
});
