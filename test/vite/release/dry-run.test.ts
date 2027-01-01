import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BuildManifest } from '../../../src/contracts/build-manifest';
import { readFeed } from '../../../src/main/updates/feed';
import { feedName } from '../../../src/main/updates/names';
import { PACKAGES, systemOf } from '../../../scripts/release/names';
import { commentOf } from '../../../scripts/release/sign';
import { hasGpgv, sha256 } from '../../fixtures/release/carried';
import { plainKey, testKey } from '../../fixtures/release/key';
import { AZURE, MAC, releaseRun, type Options } from '../../fixtures/release/release';

/**
 * `release.yml` from the tag to the draft, in this process: every step that decides something is the
 * real one, and the builds, Apple, Azure and GitHub are not. Nothing leaves the computer.
 */
const folders: string[] = [];
afterEach(() => folders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const NOW = Date.parse('2027-01-15T10:00:00Z');
const key = testKey();

function run(more: Partial<Options> = {}) {
  const work = mkdtempSync(join(tmpdir(), 'koda-dry-run-'));
  folders.push(work);
  return releaseRun({ work, version: '1.2.0', key, now: NOW, ...more });
}

describe.skipIf(!hasGpgv || process.platform === 'win32')('the workflow of a release', () => {
  it(`L29 AC 11, 12: without Apple and Azure it makes a draft of unsigned files, with feeds that the app accepts (signed by ${key.by})`, async () => {
    const { failures, results, github, lines } = await run();
    expect(failures).toEqual([]);
    expect(results['helpers-windows']?.result).toBe('skipped');
    expect(lines.filter((line) => line.includes('verify-'))).toEqual([]);
    const { draft, prerelease, contents, title } = github.release('v1.2.0');
    expect({ draft, prerelease, title }).toEqual({
      ...{ draft: true, prerelease: false, title: 'Koda 1.2.0' },
    });
    expect(github.changes).toEqual(['create v1.2.0']);
    const names = [...contents.keys()];
    for (const name of [
      ...['dmg', 'zip'].flatMap((end) =>
        ['arm64', 'x64'].map((arch) => `Koda-1.2.0-mac-${arch}-unsigned.${end}`),
      ),
      ...['Koda-Setup-1.2.0-x64-unsigned.exe', 'Koda-Setup-1.2.0-arm64-unsigned.exe'],
      ...['Koda-1.2.0-x86_64.AppImage', 'Koda-1.2.0-arm64.AppImage', 'Koda-1.2.0-amd64.deb'],
      ...['koda-relay-1.2.0.tgz', 'koda-core-1.2.0-portable.tar.gz', 'SHA256SUMS'],
      ...PACKAGES.map((target) => `build-manifest-${target}.json`),
    ])
      expect(names).toContain(name);

    for (const target of PACKAGES) {
      const system = systemOf(target);
      const bytes = github.releases.read('v1.2.0', feedName(system));
      const signature = github.releases.read('v1.2.0', `${feedName(system)}.minisig`).toString();
      const asked = { bytes, signature, publicKey: key.publicKey, system, highest: 0 };
      const linux = system.platform === 'linux';
      const feed = readFeed({ ...asked, channel: 'stable', mode: linux ? 'install' : 'notify' });
      expect(feed, target).toMatchObject({
        ...{ version: '1.2.0', stagingPercentage: 10, feedSeq: NOW / 1_000 },
        file: { url: expect.stringMatching(linux ? /AppImage$/ : /-unsigned\.(?:zip|exe)$/) },
      });
      // An app that installs by itself takes no unsigned file.
      if (!linux)
        expect(readFeed({ ...asked, channel: 'stable', mode: 'install' })).toEqual({
          refused: 'no file for this system',
        });
      expect(readFeed({ ...asked, channel: 'beta', mode: 'notify' })).toEqual({
        refused: 'channel',
      });
    }
  }, 60_000);

  it('L29 AC 12: SHA256SUMS has every file and no feed, and its signature names the version', async () => {
    const { github, failures } = await run({ key: plainKeyOnce });
    expect(failures).toEqual([]);
    const { contents } = github.release('v1.2.0');
    const sums = contents.get('SHA256SUMS')?.toString() ?? '';
    const listed = sums
      .trim()
      .split('\n')
      .map((line) => line.split('  '));
    for (const [hash, name = ''] of listed)
      expect(sha256(contents.get(name) ?? ''), name).toBe(hash);
    const free = [...contents.keys()].filter((name) => !listed.some(([, one]) => one === name));
    expect(free.sort()).toEqual(
      [
        ...['latest.yml', 'latest-mac.yml', 'latest-linux.yml', 'latest-linux-arm64.yml'],
        ...['SHA256SUMS', 'SHA256SUMS-core'],
      ]
        .flatMap((name) => [name, `${name}.minisig`])
        .concat('Koda-1.2.0-arm64.AppImage.minisig', 'Koda-1.2.0-x86_64.AppImage.minisig')
        .sort(),
    );
    const signedAs = (name: string) =>
      commentOf(
        ...([
          contents.get(name) ?? Buffer.alloc(0),
          contents.get(`${name}.minisig`)?.toString() ?? '',
          plainKeyOnce.publicKey,
        ] as const),
      );
    expect(signedAs('SHA256SUMS')).toBe('koda 1.2.0 all SHA256SUMS');
    expect(signedAs('SHA256SUMS-core')).toBe('koda 1.2.0 all SHA256SUMS-core');
    expect(signedAs('Koda-1.2.0-arm64.AppImage')).toBe(
      'koda 1.2.0 arm64 Koda-1.2.0-arm64.AppImage',
    );
  }, 60_000);

  it('L29 §5.7: the page has the changes by area, the first start of each system and how to check', async () => {
    const { github } = await run({ key: plainKeyOnce });
    const { notes } = github.release('v1.2.0');
    expect(notes).toContain(
      '### core\n\n- db: read a large table in parts\n- remote: name one address\n\n' +
        '### ui\n\n- show the notices\n\n### other\n\n- Make it start',
    );
    expect(notes).not.toContain('this was in the first version');
    for (const words of ['Open Anyway', 'Run anyway', 'chmod +x', 'gh attestation verify'])
      expect(notes).toContain(words);
    expect(notes).toContain(`minisign -Vm SHA256SUMS -P ${plainKeyOnce.publicKey}`);
  }, 60_000);

  it('L29 AC 11: with Apple and Azure the helpers are signed before their hashes go into a manifest', async () => {
    const { failures, github, lines } = await run({
      ...{ key: plainKeyOnce, vars: AZURE.vars, secrets: { ...MAC, ...AZURE.secrets } },
    });
    expect(failures).toEqual([]);
    const names = [...github.release('v1.2.0').contents.keys()];
    expect(names).toContain('Koda-1.2.0-mac-arm64.zip');
    expect(names.filter((name) => name.includes('unsigned'))).toEqual([]);
    expect(lines.filter((line) => line.includes('verify-'))).toHaveLength(4);
    for (const target of PACKAGES) {
      const manifest = JSON.parse(
        github.releases.read('v1.2.0', `build-manifest-${target}.json`).toString(),
      ) as BuildManifest;
      expect(manifest).toMatchObject({ signingTrack: 'signed', updateMode: 'install' });
      const hashOf = (system: 'darwin-arm64' | 'win32-x64') =>
        manifest.hostHelpers[system]?.kodaHook.sha256;
      expect(hashOf('darwin-arm64')).toBe(
        sha256(`host-helpers/darwin-arm64/koda-hook signed by ${'A1'.repeat(20)}`),
      );
      expect(hashOf('win32-x64')).toBe(
        sha256('host-helpers/win32-x64/koda-hook.exe signed by nobody and Azure'),
      );
    }
    expect(github.release('v1.2.0').notes).not.toContain('not signed');
  }, 60_000);

  it('L29 AC 11: no key, half a set of secrets or another version stops it before a build', async () => {
    const cases: [Partial<Options>, RegExp][] = [
      [{ secrets: { RELEASE_SIGNING_KEY: '' } }, /RELEASE_SIGNING_KEY is not set/],
      [{ vars: { KODA_RELEASE_PUBLIC_KEY: '' } }, /KODA_RELEASE_PUBLIC_KEY is not set/],
      [{ vars: { KODA_RELEASE_PUBLIC_KEY: plainKey().publicKey } }, /README\.md does not name/],
      [{ key: { ...plainKeyOnce, sign: plainKey().sign } }, /The app would refuse/],
      [{ secrets: { APPLE_API_KEY_ID: 'x' } }, /signed track of mac also needs MAC_CERT_P12/],
      [{ vars: { AZURE_SIGNING_PROFILE: 'x' } }, /signed track of windows also needs AZURE_TENANT/],
      [{ tag: 'v1.2.1' }, /The tag is v1\.2\.1, and package\.json has the version 1\.2\.0/],
      [{ tag: 'v1.2.0-rc.1' }, /is no tag of a release/],
    ];
    for (const [more, reason] of cases) {
      const { failures, results, github } = await run({ key: plainKeyOnce, ...more });
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatch(reason);
      expect(failures[0]).not.toContain(plainKeyOnce.secret);
      const others = Object.entries(results).filter(([name]) => name !== 'check');
      expect(others.map(([, { result }]) => result)).toEqual(others.map(() => 'skipped'));
      expect(github.changes).toEqual([]);
    }
  }, 60_000);

  it('L29 AC 19: a package that does not start is taken out and told, and the rest goes on', async () => {
    const { failures, github, said } = await run({
      ...{ key: plainKeyOnce, broken: ['win32-arm64', 'linux-arm64'] },
    });
    expect(failures).toEqual([]);
    const { contents, notes } = github.release('v1.2.0');
    const names = [...contents.keys()];
    expect(names).not.toContain('Koda-Setup-1.2.0-arm64-unsigned.exe');
    expect(names).not.toContain('latest-linux-arm64.yml');
    expect(contents.get('latest.yml')?.toString()).not.toContain('arm64');
    expect(notes).toContain('- Windows on ARM: this version does not start there');
    expect(said.filter((line) => line.startsWith('::error::'))).toHaveLength(2);
  }, 60_000);

  it('L29 AC 19: files that only an emulator started say -preview, also in the feed', async () => {
    const { failures, github } = await run({
      key: plainKeyOnce,
      before: (call) => {
        if (call.line.includes('pack win32-arm64'))
          call.line = call.line.replace('native', 'emulated');
      },
    });
    expect(failures).toEqual([]);
    const { contents, notes } = github.release('v1.2.0');
    const name = 'Koda-Setup-1.2.0-arm64-unsigned-preview.exe';
    expect([...contents.keys()]).toEqual(expect.arrayContaining([name, `${name}.blockmap`]));
    expect(contents.get('latest.yml')?.toString()).toContain(`url: ${name}`);
    expect(notes).toContain('Windows on ARM: built and tested under emulation');
  }, 60_000);

  it('L29 AC 12: a file that is missing or changed on its way stops the release', async () => {
    const spoil = (change: (folder: string) => void): Partial<Options> => ({
      key: plainKeyOnce,
      before: ({ line, root }) => {
        if (/index\.ts gather /.test(line)) change(join(root, 'out/ship'));
      },
    });
    const cases: [Partial<Options>, RegExp][] = [
      [
        spoil((ship) => rmSync(join(ship, 'package-darwin-x64'), { recursive: true })),
        /Nothing came from darwin-x64/,
      ],
      [
        spoil((ship) => rmSync(join(ship, 'package-darwin-x64/Koda-1.2.0-mac-x64-unsigned.zip'))),
        /names Koda-1\.2\.0-mac-x64-unsigned\.zip, which is not here/,
      ],
      [
        spoil((ship) =>
          writeFileSync(join(ship, 'package-win32-x64/Koda-Setup-1.2.0-x64-unsigned.exe'), 'x'),
        ),
        /Koda-Setup-1\.2\.0-x64-unsigned\.exe is not the file of the feed/,
      ],
      [
        {
          key: plainKeyOnce,
          before: ({ line, root }) => {
            if (/index\.ts sums /.test(line))
              rmSync(join(root, 'out/release/koda-core-1.2.0-win32-x64.zip'));
          },
        },
        /missing: koda-core-1\.2\.0-win32-x64\.zip/,
      ],
    ];
    for (const [more, reason] of cases) {
      const { failures, github } = await run(more);
      expect(failures.join('\n')).toMatch(reason);
      expect(github.changes).toEqual([]);
    }
  }, 60_000);

  it('L29 §4.2: a beta is a pre-release, and an old draft is not written over', async () => {
    const { github, failures } = await run({ key: plainKeyOnce, version: '1.2.0-beta.3' });
    expect(failures).toEqual([]);
    expect(github.release('v1.2.0-beta.3')).toMatchObject({ draft: true, prerelease: true });
    const again = await run({ key: plainKeyOnce, version: '1.2.0-beta.3', github });
    expect(again.failures.join()).toMatch(/Delete the old draft of v1\.2\.0-beta\.3 first/);
  }, 60_000);
});
const plainKeyOnce = plainKey();
