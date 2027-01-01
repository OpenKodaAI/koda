import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BuildManifest } from '../../../src/contracts/build-manifest';
import type { CoreBundles, HostHelpers } from '../../../src/contracts/host-builds';
import { tarGz } from '../../../scripts/host-bundle/archive';
import { needed } from '../../../scripts/host-bundle/check';
import { isWindows, TARGETS } from '../../../scripts/host-bundle/targets';
import { browserFile } from '../../../scripts/package/publish/browsers';
import { releaseProblems } from '../../../scripts/package/publish/check';
import { fetchBrowsers, fetchRuntimes } from '../../../scripts/package/publish/fetch';
import { nodePinProblems } from '../../../scripts/package/publish/node-pins';
import { dearmoured } from '../../../scripts/package/publish/openpgp';
import { PLATFORMS, runtimeFile } from '../../../scripts/package/publish/runtimes';
import {
  BASE,
  browsers,
  bundle,
  hasGpgv,
  NODE,
  pin,
  runtimes,
  sha256,
  SUMS,
  vendor,
  VENDOR_FILES,
} from '../../fixtures/release/carried';

const root = resolve(import.meta.dirname, '../../..');
const folders: string[] = [];
afterEach(() => folders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** The form of minisign, with a key that lives as long as the test. */
function signer() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const id = Buffer.from('koda-key');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const made = (file: Buffer) => {
    const own = sign(null, createHash('blake2b512').update(file).digest(), privateKey);
    const comment = 'koda 1.0.0 all SHA256SUMS-core';
    const both = sign(null, Buffer.concat([own, Buffer.from(comment)]), privateKey);
    const head = Buffer.concat([Buffer.from('ED'), id, own]).toString('base64');
    return `untrusted comment: test\n${head}\ntrusted comment: ${comment}\n${both.toString('base64')}\n`;
  };
  return { key: Buffer.concat([Buffer.from('Ed'), id, raw]).toString('base64'), sign: made };
}

/** A release that has everything. `change` breaks it before its lists are signed. */
async function release(change: (files: Map<string, Buffer>) => void = () => undefined) {
  const made = mkdtempSync(join(tmpdir(), 'koda-release-'));
  folders.push(made);
  const folder = join(made, 'files');
  const keys = join(made, 'keys');
  mkdirSync(keys);
  copyFileSync(join(VENDOR_FILES, 'node-test-key.asc'), join(keys, 'test.asc'));
  const managedRuntimes = await fetchRuntimes(folder, runtimes(), BASE, vendor);
  const browserBuilds = await fetchBrowsers(folder, browsers, BASE, vendor);
  const files = new Map<string, Buffer>();
  const coreBundles: CoreBundles = {};
  for (const target of TARGETS) {
    const file = `koda-core-1.0.0-${target}${isWindows(target) ? '.zip' : '.tar.gz'}`;
    files.set(file, bundle(target));
  }
  change(files);
  for (const target of TARGETS)
    for (const [file, data] of files)
      if (file.startsWith(`koda-core-1.0.0-${target}.`))
        coreBundles[target] = { url: BASE + file, ...pin(data) };
  const sums = Buffer.from([...files].map(([name, data]) => `${sha256(data)}  ${name}\n`).join(''));
  const { key, sign: seal } = signer();
  files.set('SHA256SUMS-core', sums);
  files.set('SHA256SUMS-core.minisig', Buffer.from(seal(sums)));
  for (const [name, data] of files) writeFileSync(join(folder, name), data);
  const hostHelpers: HostHelpers = Object.fromEntries(
    PLATFORMS.filter((name) => !name.includes('musl')).map((name) => [
      name,
      { kodaHook: pin(Buffer.from(name)) },
    ]),
  );
  const manifest = { coreBundles, hostHelpers, managedRuntimes, browserBuilds };
  const check = (over: Partial<Parameters<typeof releaseProblems>[0]> = {}) =>
    releaseProblems({
      ...{ folder, keys, publicKey: key, machine: '/home/builder/koda' },
      manifest: manifest as unknown as BuildManifest,
      revision: browsers[0]?.revision ?? '',
      ...over,
    });
  const put = (name: string, data: string) => writeFileSync(join(folder, name), data);
  return { folder, keys, manifest, check, put };
}

describe.skipIf(!hasGpgv)('a release as a whole (L29 §5.6, §5.10)', () => {
  it('L29 AC 13, 17, 25: one that has every file with its hash and its signatures is complete', async () => {
    const { check, manifest } = await release();
    expect(check()).toEqual([]);
    expect(Object.keys(manifest.coreBundles)).toHaveLength(TARGETS.length);
  });

  it('L29 AC 13: a changed bundle, a wrong list, another key or a new glibc stops it', async () => {
    const name = 'koda-core-1.0.0-linux-x64.tar.gz';
    const changed = await release();
    changed.put(name, 'something else');
    expect(changed.check()).toEqual([`${name} is not the file of the build manifest`]);

    const list = await release();
    list.put('SHA256SUMS-core', `${'0'.repeat(64)}  ${name}\n`);
    expect(list.check()).toContain('The key of the app did not sign SHA256SUMS-core');
    expect(list.check()).toContain('SHA256SUMS-core has another hash for ' + name);
    for (const publicKey of [undefined, signer().key])
      expect((await release()).check({ publicKey })).toEqual([
        'The key of the app did not sign SHA256SUMS-core',
      ]);

    const tooNew = await release((files) => {
      const path = 'app/node_modules/a/build/Release/a.node';
      const data = Buffer.from('\x7fELF\0GLIBC_2.34\0', 'latin1');
      const entries = [...needed('linux-x64')].map((one) => ({ path: one, data: Buffer.alloc(1) }));
      files.set(
        name,
        tarGz(
          [...entries, { path, data }].map((one) => ({ ...one, executable: false })),
          0,
          1,
        ),
      );
    });
    expect(tooNew.check()).toEqual([
      `${name}: asks for GLIBC_2.34: app/node_modules/a/build/Release/a.node`,
    ]);
  });

  it('L29 AC 13: a target without a bundle stops it, and so does a file that is not attached', async () => {
    const { check, manifest } = await release((files) =>
      files.delete('koda-core-1.0.0-linux-musl-arm64.tar.gz'),
    );
    expect(check()).toEqual(['coreBundles has nothing for linux-musl-arm64']);
    const portable = manifest.coreBundles.portable;
    if (portable) portable.url = BASE + 'elsewhere.tar.gz';
    expect(check()).toContain('missing: elsewhere.tar.gz');
  });

  it('L29 AC 17: an archive or a list of a vendor that is not the pinned one stops it', async () => {
    const [first] = runtimes();
    if (!first) throw new Error('no runtime');
    const archive = await release();
    archive.put(runtimeFile(first), 'archive changed on its way');
    expect(archive.check()).toEqual([`${runtimeFile(first)} is not the pinned file`]);

    const list = await release();
    list.put(`sums-node-${NODE}.txt`, SUMS.toString().replace(/^./, '0'));
    expect(list.check().join('\n')).toMatch(/sums-node-24\.24\.0\.txt: gpgv: BAD signature/);

    const stranger = await release();
    copyFileSync(
      join(root, 'resources/keys/nodejs/5BE8A3F6C8A5C01D106C0AD820B1A390B168D356.asc'),
      join(stranger.keys, 'test.asc'),
    );
    expect(stranger.check().join('\n')).toMatch(/No public key/);

    const uv = await release();
    uv.put('sums-linux-x64.tar.gz.txt', `${'0'.repeat(64)} *linux-x64.tar.gz\n`);
    expect(uv.check()).toEqual(['sums-linux-x64.tar.gz.txt has another hash for linux-x64.tar.gz']);
  });

  it('L29 AC 17: every platform needs its runtimes and its helpers', async () => {
    const { check, manifest } = await release();
    manifest.managedRuntimes = manifest.managedRuntimes.filter(
      ({ kind, os, arch }) => kind !== 'uv' || os !== 'linux-musl' || arch !== 'arm64',
    );
    delete manifest.hostHelpers['win32-arm64'];
    const [first] = manifest.managedRuntimes;
    delete first?.mirrorUrl;
    expect(check()).toEqual([
      'hostHelpers has nothing for win32-arm64',
      'managedRuntimes has no uv for linux-musl-arm64',
      `managedRuntimes does not name runtime-node-${NODE}-darwin-x64.tar.gz as its copy`,
    ]);
  });

  it('L29 AC 25: every platform has the browser of `playwright-core` with the attached archive', async () => {
    const { check, manifest, put } = await release();
    expect(Object.keys(manifest.browserBuilds).sort()).toEqual(
      PLATFORMS.filter((name) => !name.includes('musl')).sort(),
    );
    expect(manifest.browserBuilds['win32-arm64']).toEqual(manifest.browserBuilds['win32-x64']);
    expect(check({ revision: '1' })).toHaveLength(6);
    const [mac] = browsers;
    if (!mac) throw new Error('no browser');
    put(browserFile(mac), 'another archive');
    delete manifest.browserBuilds['linux-arm64'];
    expect(check()).toEqual([
      `${browserFile(mac)} is not the file of the build manifest`,
      'browserBuilds has nothing for linux-arm64',
    ]);
  });
});

describe('the pins of Node in the repository', () => {
  const pins = JSON.parse(
    readFileSync(join(root, 'scripts/host-bundle/node.json'), 'utf8'),
  ) as Record<string, { url: string; sha256: string }>;
  const targets = TARGETS.filter((target) => target !== 'portable');

  it.skipIf(!hasGpgv)('L29 AC 17: are compared with the signed list of their release', async () => {
    const keys = mkdtempSync(join(tmpdir(), 'koda-keys-'));
    folders.push(keys);
    copyFileSync(join(VENDOR_FILES, 'node-test-key.asc'), join(keys, 'test.asc'));
    const good = Object.fromEntries(
      targets.map((target) => {
        const { url } = pins[target] ?? { url: '' };
        const data = 'archive ' + basename(url);
        return [target, { url, size: data.length, sha256: sha256(data) }];
      }),
    );
    const check = (given: object) =>
      nodePinProblems({ version: NODE, ...given }, targets, keys, vendor);
    expect(await check(good)).toEqual([]);
    const wrong = { ...good, 'win32-arm64': { ...good['win32-arm64'], sha256: '0'.repeat(64) } };
    expect(await check(wrong)).toEqual([
      `node-v${NODE}-win-arm64.zip has another hash in https://nodejs.org/dist/v${NODE}/SHASUMS256.txt`,
    ]);
    expect(await check({ ...good, 'darwin-x64': undefined })).toEqual(['no pin for darwin-x64']);
  });

  it('L29 AC 17: every committed key is the one that its name says', () => {
    const keys = join(root, 'resources/keys/nodejs');
    const files = readdirSync(keys).filter((name) => name.endsWith('.asc'));
    expect(files).toHaveLength(8);
    for (const file of files)
      expect(fingerprint(dearmoured(readFileSync(join(keys, file), 'utf8')))).toBe(
        file.slice(0, -4),
      );
  });
});

/** RFC 4880 §4.2 and §12.2: the first packet is the key, in the old form or the new one. */
function fingerprint(data: Buffer): string {
  const [tag = 0, first = 0, second = 0] = data;
  const [start, length] =
    tag === 0x99
      ? [3, first * 256 + second]
      : tag === 0x98 || first < 192
        ? [2, first]
        : [3, (first - 192) * 256 + second + 192];
  const head = Buffer.from([0x99, length >> 8, length & 0xff]);
  return createHash('sha1')
    .update(Buffer.concat([head, data.subarray(start, start + length)]))
    .digest('hex')
    .toUpperCase();
}
