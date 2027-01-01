import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { create } from 'tar';
import { it, expect, vi } from 'vitest';
import { sha256Hex } from '../../workspace';
import { writeZip } from '../../storage';
import { launchTestDb } from '../../../../test/fixtures/mcp-launch/testing';
import { createRuntimeManager } from './runtime';
import { unpackRuntime } from './unpack';
import type { ManagedRuntimePin } from '../runtime-pins';

async function fixture(home: string, version: string) {
  const folder = join(home, version);
  await mkdir(join(folder, 'bin'), { recursive: true });
  await mkdir(join(folder, 'lib/node_modules/npm/bin'), { recursive: true });
  await writeFile(join(folder, 'bin/node'), '#!/bin/sh\necho v' + version + '\n', { mode: 0o700 });
  await writeFile(join(folder, 'lib/node_modules/npm/bin/npm-cli.js'), '');
  const file = folder + '.tgz';
  await create({ cwd: home, file, gzip: true }, [version]);
  return readFile(file);
}
function nodePin(bytes: Buffer, version: string): ManagedRuntimePin {
  return {
    kind: 'node',
    os: 'linux',
    arch: 'x64',
    bytes: bytes.length,
    sha256: sha256Hex(bytes),
    url: 'https://nodejs.org/test.tar.gz',
    version,
  };
}
it('L15 AC 34 persists checksum refusal and never retries a bad pin', async ({
  onTestFinished,
}) => {
  const t = launchTestDb();
  onTestFinished(t.close);
  const bytes = await fixture(t.home, '26.1.0');
  const pin = nodePin(bytes, '26.1.0');
  const send = vi.fn(async () => new Response(new Uint8Array(bytes.length)));
  const deps = {
    ...t,
    env: { PATH: '' },
    transport: { send },
    pin: () => pin,
    preferManaged: () => true,
    stopRuntime: async () => [],
  };
  const before = t.feed.head();
  for (let i = 0; i < 2; i++) {
    const manager = createRuntimeManager(deps);
    await expect(manager.install('node')).rejects.toMatchObject({
      code: 'mcp.runtime_verify_failed',
    });
    expect(existsSync(join(t.root, 'runtime/node-26.1.0'))).toBe(false);
    await manager.close();
  }
  expect(t.feed.head()).toBeGreaterThan(before);
  expect(send).toHaveBeenCalledTimes(1);
});
it.skipIf(process.platform === 'win32')(
  'L15 AC 26, L15 AC 34 uses a verified managed node and retains the old major until consent',
  async ({ onTestFinished }) => {
    const t = launchTestDb();
    onTestFinished(t.close);
    let bytes = await fixture(t.home, '26.0.0');
    let pin = nodePin(bytes, '26.0.0');
    const send = vi.fn(async () => new Response(new Uint8Array(bytes)));
    const stopRuntime = vi.fn(async () => ['mcp_example']);
    const manager = createRuntimeManager({
      ...t,
      env: { PATH: '' },
      pin: () => pin,
      transport: { send },
      preferManaged: () => false,
      stopRuntime,
    });
    await expect(manager.acquire('node')).rejects.toMatchObject({
      code: 'mcp.runtime_missing',
      messageRef: { params: { tool: 'node', offerManaged: 'true' } },
    });
    expect(send).not.toHaveBeenCalled();
    await manager.install('node');
    const old = await manager.acquire('node');
    expect(old.command).toBe(join(t.root, 'runtime/node-26.0.0/bin/node'));
    bytes = await fixture(t.home, '26.1.0');
    pin = nodePin(bytes, '26.1.0');
    const current = await manager.acquire('node');
    expect(existsSync(old.command)).toBe(true);
    await old.release();
    expect(existsSync(old.command)).toBe(false);
    bytes = await fixture(t.home, '27.1.0');
    pin = nodePin(bytes, '27.1.0');
    await expect(manager.acquire('node')).rejects.toMatchObject({ code: 'mcp.runtime_missing' });
    expect(send).toHaveBeenCalledTimes(2);
    await current.release();
    expect((await manager.removeRuntime({ kind: 'node' })).value.stoppedServers).toEqual([
      'mcp_example',
    ]);
    expect(existsSync(current.command)).toBe(false);
    await manager.close();
  },
);
it.skipIf(process.platform === 'win32')(
  'L15 AC 35 selects a qualifying system runtime until preference changes',
  async ({ onTestFinished }) => {
    const t = launchTestDb();
    onTestFinished(t.close);
    const bytes = await fixture(t.home, '22.1.0');
    const bin = join(t.home, '22.1.0/bin');
    await writeFile(
      join(bin, 'node'),
      '#!/bin/sh\nif [ $# = 1 ]; then echo v22.1.0; else echo 10.0.1; fi\n',
    );
    const send = vi.fn(async () => new Response(new Uint8Array(bytes)));
    let managed = false;
    const m = createRuntimeManager({
      ...t,
      env: { PATH: bin },
      transport: { send },
      pin: () => nodePin(bytes, '22.1.0'),
      preferManaged: () => managed,
      stopRuntime: async () => [],
    });
    expect((await m.acquire('node')).source).toBe('system');
    expect(send).not.toHaveBeenCalled();
    await m.install('node');
    managed = true;
    const lease = await m.acquire('node');
    expect(lease.source).toBe('managed');
    await lease.release();
    await m.close();
  },
);
it('L15 AC 34 unpacks a bounded ZIP with and without a vendor directory', async ({
  onTestFinished,
}) => {
  const t = launchTestDb();
  onTestFinished(t.close);
  for (const entry of ['uv.exe', 'bundle/uv.exe']) {
    const file = join(t.home, entry.includes('/') ? 'bundle.zip' : 'root.zip');
    await writeZip(file, [{ name: entry, bytes: Buffer.from('fixture') }]);
    const folder = file + '.dir';
    await mkdir(folder);
    await unpackRuntime(file, folder, true, new AbortController().signal);
    expect(await readFile(join(folder, 'uv.exe'), 'utf8')).toBe('fixture');
  }
});

async function archive(home: string, fill: (root: string) => Promise<void>, absolute = false) {
  const root = join(home, 'made/bundle');
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'node'), 'fixture');
  await fill(root);
  const file = join(home, 'made.tgz');
  const cwd = join(home, 'made');
  await create({ cwd, file, gzip: true, preservePaths: absolute }, [absolute ? root : 'bundle']);
  const folder = join(home, 'out');
  await mkdir(folder);
  return {
    folder,
    unpack: () => unpackRuntime(file, folder, false, new AbortController().signal),
  };
}
it('L15 AC 34 leaves a link inside the archive out and keeps the files', async ({
  onTestFinished,
}) => {
  const t = launchTestDb();
  onTestFinished(t.close);
  const a = await archive(t.home, (root) => symlink('node', join(root, 'npm')));
  await a.unpack();
  expect(await readdir(a.folder)).toEqual(['node']);
});
it.each([
  ['goes up', '../../secret'],
  ['is absolute', '/etc/hosts'],
  ['is absolute on Windows', 'C:/Windows/win.ini'],
  ['is a folder of another computer', '\\\\server\\share'],
])('L15 AC 34 refuses an archive with a link that %s', async (_name, target) => {
  const t = launchTestDb();
  try {
    const a = await archive(t.home, (root) => symlink(target, join(root, 'npm')));
    await expect(a.unpack()).rejects.toMatchObject({ code: 'mcp.runtime_verify_failed' });
    expect(await readdir(a.folder)).toEqual([]);
  } finally {
    t.close();
  }
});
it('L15 AC 34 refuses an archive with an absolute path', async ({ onTestFinished }) => {
  const t = launchTestDb();
  onTestFinished(t.close);
  const a = await archive(t.home, async () => undefined, true);
  await expect(a.unpack()).rejects.toMatchObject({ code: 'import.unsafe_path' });
  expect(await readdir(a.folder)).toEqual([]);
});
