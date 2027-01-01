import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { tempDir } from '../../kernel/testing';
import { openHostBuilds, type HostBuildsDeps } from './builds';

const PIN = { size: 3, sha256: 'a'.repeat(64) };
const BUNDLE = { ...PIN, url: 'https://releases.example.com/core.tar.gz' };
const signal = new AbortController().signal;

let dir: ReturnType<typeof tempDir>;
let warn: ReturnType<typeof vi.fn<(message: string) => void>>;
beforeEach(() => {
  dir = tempDir();
  warn = vi.fn();
});
afterEach(() => dir.cleanup());

const open = (over: Partial<HostBuildsDeps> = {}) =>
  openHostBuilds({
    resourceDirs: [join(dir.path, 'none'), dir.path],
    download: () => Promise.reject(new Error('unused')),
    logger: { warn },
    ...over,
  });
const manifest = (value: unknown) =>
  writeFileSync(join(dir.path, 'build-manifest.json'), JSON.stringify(value));

it('reads what may go to a host and leaves the rest of the manifest alone', () => {
  manifest({
    version: '1.2.3',
    coreBundles: { 'linux-x64': BUNDLE },
    hostHelpers: { 'linux-x64': { kodaHook: PIN } },
    releasePublicKey: 'RWkey',
  });
  expect(open()).toMatchObject({
    manifest: {
      coreBundles: { 'linux-x64': BUNDLE },
      hostHelpers: { 'linux-x64': { kodaHook: PIN } },
    },
    releasePublicKey: 'RWkey',
  });
  expect(warn).not.toHaveBeenCalled();
});

it('installs nothing when the manifest is missing or wrong', () => {
  const empty = { coreBundles: {}, hostHelpers: {} };
  expect(open().manifest).toEqual(empty);
  expect(warn).not.toHaveBeenCalled();
  for (const wrong of [
    { coreBundles: { 'linux-x64': { ...BUNDLE, url: 'http://releases.example.com/x' } } },
    // A key that is not one must not turn into a build without a signature.
    { coreBundles: { 'linux-x64': BUNDLE }, releasePublicKey: 7 },
  ]) {
    manifest(wrong);
    expect(open().manifest).toEqual(empty);
    expect(warn).toHaveBeenLastCalledWith('hosts.manifest_invalid');
  }
});

it('gives the helper of the system of the host, and no link', async () => {
  const at = join(dir.path, 'host-helpers', 'linux-x64');
  mkdirSync(at, { recursive: true });
  mkdirSync(join(dir.path, 'host-helpers', 'win32-x64'));
  writeFileSync(join(at, 'koda-hook'), 'linux');
  writeFileSync(join(dir.path, 'host-helpers', 'win32-x64', 'koda-hook.exe'), 'windows');
  symlinkSync(join(at, 'koda-hook'), join(at, 'koda-netbridge'));
  expect(await text(await open().helper('linux-x64', 'kodaHook'))).toBe('linux');
  expect(await text(await open().helper('win32-x64', 'kodaHook'))).toBe('windows');
  await expect(open().helper('linux-x64', 'kodaNetbridge')).rejects.toMatchObject({
    code: 'host.install_failed',
  });
});

it('ends a download that is too long, and its connection in every case', async () => {
  const close = vi.fn(() => Promise.resolve());
  const answer = (...parts: string[]) =>
    open({
      download: () =>
        Promise.resolve({ body: Readable.from(parts.map((part) => Buffer.from(part))), close }),
    }).download(BUNDLE.url, 3, signal);
  expect(await text(await answer('ab', 'c'))).toBe('abc');
  await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  await expect(text(await answer('ab', 'cd'))).rejects.toMatchObject({ code: 'net.too_large' });
  await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(2));
  const broken = open({
    download: () =>
      Promise.resolve({
        body: new Readable({
          read() {
            this.destroy(new Error('reset'));
          },
        }),
        close,
      }),
  });
  await expect(text(await broken.download(BUNDLE.url, 3, signal))).rejects.toMatchObject({
    code: 'net.unreachable',
  });
  await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(3));
});

it('gives a host with musl the program for Linux, which is static (L29 §5.2)', async () => {
  const at = join(dir.path, 'host-helpers', 'linux-arm64');
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, 'koda-hook'), 'static');
  manifest({ hostHelpers: { 'linux-arm64': { kodaHook: PIN } } });
  const builds = open();
  expect(builds.manifest.hostHelpers['linux-musl-arm64']).toEqual({ kodaHook: PIN });
  expect(builds.manifest.hostHelpers['linux-musl-x64']).toBeUndefined();
  expect(await text(await builds.helper('linux-musl-arm64', 'kodaHook'))).toBe('static');
});
