import { expect, it } from 'vitest';
import { BuildManifestSchema, packageParts, PackagePartSchema } from './build-manifest';

const sha256 = 'a'.repeat(64);
const manifest = {
  version: '1.2.3',
  commit: 'b'.repeat(64),
  buildDate: '2026-12-30T15:15:32.000Z',
  channel: 'stable',
  platform: 'linux',
  arch: 'x64',
  signingTrack: 'unsigned',
  updateMode: 'notify',
  contractVersion: '0.12.0',
  schemaVersion: '20261231000500_link_runs',
  coreBundles: {},
  hostHelpers: { 'linux-x64': { kodaHook: { size: 1, sha256 } } },
  managedRuntimes: [
    {
      kind: 'uv',
      version: '1.0.0',
      os: 'linux',
      arch: 'x64',
      url: 'https://example.com/uv',
      bytes: 1,
      sha256,
    },
  ],
  missingParts: [],
};
const accepts = (change: object) =>
  BuildManifestSchema.safeParse({ ...manifest, ...change }).success;

it('takes a manifest without what the build does not have', () => {
  expect(accepts({})).toBe(true);
  expect(accepts({ browserBuilds: {}, releasePublicKey: 'key' })).toBe(true);
  expect(accepts({ somethingElse: true })).toBe(false);
});

it('only a signed build has the update mode that installs', () => {
  expect(accepts({ signingTrack: 'signed', updateMode: 'install' })).toBe(true);
  expect(accepts({ updateMode: 'install' })).toBe(false);
  expect(accepts({ updateMode: 'off' })).toBe(true);
});

it('names a missing part from the list, with a reason', () => {
  const part = 'host-helpers/darwin-arm64/koda-desk';
  expect(accepts({ missingParts: [{ part, reason: 'program_not_written' }] })).toBe(true);
  expect(accepts({ missingParts: [{ part }] })).toBe(false);
  expect(accepts({ missingParts: [part] })).toBe(false);
  expect(accepts({ missingParts: [{ part: 'app.asar', reason: 'developer_build' }] })).toBe(false);
});

it('every host with `koda-hook` has its other programs on the list of parts', () => {
  const programs = (target: string) =>
    PackagePartSchema.options
      .filter((part) => part.startsWith(`host-helpers/${target}/`))
      .map((part) => part.slice(`host-helpers/${target}/`.length));
  const linux = ['koda-hook', 'koda-netbridge', 'koda-desk'];
  const windows = ['koda-hook', 'koda-git-credential', 'koda-desk', 'koda-winsup'];
  for (const arch of ['x64', 'arm64']) {
    expect(programs(`linux-${arch}`)).toEqual(linux);
    expect(programs(`win32-${arch}`)).toEqual(windows.map((name) => name + '.exe'));
    expect(programs(`darwin-${arch}`)).toEqual(['koda-hook', 'koda-desk']);
  }
});

it('only a package for macOS has the addons of main', () => {
  const addons = ['addons/koda-keychain.node', 'addons/koda-guide.node'];
  expect(packageParts('darwin')).toEqual(PackagePartSchema.options);
  for (const platform of ['linux', 'win32'])
    expect(packageParts(platform)).toEqual(
      PackagePartSchema.options.filter((part) => !addons.includes(part)),
    );
});
