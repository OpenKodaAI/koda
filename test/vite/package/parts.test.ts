import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PackagePartSchema, type PackagePart } from '../../../src/contracts/build-manifest';
import { problems } from '../../../scripts/host-bundle/check';
import { KNOWN_GAPS } from '../../../scripts/package/gaps';
import { missingParts, partsOf, pinsOf } from '../../../scripts/package/parts';
import { MOST_BYTES, sizeProblems } from '../../../scripts/package/size';
import { macSigning, windowsSigning } from '../../../scripts/package/signing';
import { SIGNING_VARIABLES, trackOf } from '../../../scripts/package/track';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** `out/` with every part except these. */
function built(without: readonly PackagePart[]) {
  const out = mkdtempSync(join(tmpdir(), 'koda-parts-'));
  roots.push(out);
  const parts = partsOf({ platform: 'linux', arch: 'x64' }, out);
  for (const { part, from } of parts)
    if (!without.includes(part)) {
      mkdirSync(dirname(from), { recursive: true });
      writeFileSync(from, part);
    }
  return parts;
}
const HOOK = 'host-helpers/linux-x64/koda-hook';
const DESK = 'host-helpers/win32-x64/koda-desk.exe';

describe('the parts of a package', () => {
  it('L29 AC 2: a missing part stops the build and is named', () => {
    expect(() => missingParts(built([HOOK]), undefined, {})).toThrow(
      `The package is missing ${HOOK}`,
    );
    expect(missingParts(built([]), undefined, {})).toEqual([]);
  });

  it('L29 AC 2: a gap of the list is allowed with its reason, and only that one', () => {
    const gaps = { [DESK]: 'program_not_written' as const };
    expect(missingParts(built([DESK]), undefined, gaps)).toEqual([
      { part: DESK, reason: 'program_not_written' },
    ]);
    expect(() => missingParts(built([DESK, HOOK]), undefined, gaps)).toThrow(HOOK);
  });

  it('L29 AC 2: a part that is there and still on the list stops the build', () => {
    expect(() => missingParts(built([]), undefined, { [DESK]: 'program_not_written' })).toThrow(
      `Take these out of scripts/package/gaps.ts, they are built: ${DESK}`,
    );
  });

  it('L29 AC 2: a developer build goes without a part only when it is told to', () => {
    expect(missingParts(built([HOOK]), 'all', {})).toEqual([
      { part: HOOK, reason: 'developer_build' },
    ]);
    expect(() => missingParts(built([HOOK]), 'yes', {})).toThrow(HOOK);
  });

  it('copies the helper of this system also to where the app starts it', () => {
    const to = built([]).find(({ part }) => part === HOOK)?.to;
    expect(to).toEqual([HOOK, 'helpers/koda-hook']);
    expect(built([]).find(({ part }) => part === DESK)?.to).toEqual([DESK]);
  });

  it('L03 AC 50: a package for a Mac has the addons of its own processor, where the signature of the app covers them', () => {
    const addons = partsOf({ platform: 'darwin', arch: 'arm64' }, '/out').filter(({ part }) =>
      part.startsWith('addons/'),
    );
    expect(addons).toEqual(
      ['koda-keychain.node', 'koda-guide.node'].map((name) => ({
        part: `addons/${name}`,
        from: join('/out', 'helpers/darwin-arm64', name),
        to: [`addons/${name}`],
      })),
    );
    const [ignored = ''] = [macSigning({}).signIgnore].flat();
    const inside = '/Koda.app/Contents/Resources/resources/';
    expect(`${inside}helpers/koda-hook`).toMatch(new RegExp(String(ignored)));
    expect(`${inside}addons/koda-keychain.node`).not.toMatch(new RegExp(String(ignored)));
    expect(built([]).some(({ part }) => part.startsWith('addons/'))).toBe(false);
  });

  it('gives a host no helper at all without `koda-hook`', () => {
    expect(Object.keys(pinsOf(built(['host-helpers/linux-arm64/koda-hook'])))).not.toContain(
      'linux-arm64',
    );
    expect(pinsOf(built([]))['linux-x64']?.kodaHook.size).toBe(HOOK.length);
  });

  it('has gaps only for helpers, never for the app of the phone', () => {
    for (const part of Object.keys(KNOWN_GAPS)) {
      expect(PackagePartSchema.options).toContain(part);
      expect(part).toMatch(/^host-helpers\//);
    }
  });

  it('L29 AC 2: a bundle for a Mac needs `koda-disclaim` beside Node', () => {
    const missing = 'missing: bin/koda-disclaim';
    for (const target of ['darwin-arm64', 'darwin-x64'] as const)
      expect(problems([], target, '/build')).toContain(missing);
    expect(problems([], 'linux-x64', '/build')).not.toContain(missing);
  });
});

describe('the size gate', () => {
  it('L29 AC 21: an installer of 200 MB is accepted and one byte more is not', () => {
    expect(sizeProblems([{ path: 'a.dmg', size: MOST_BYTES }])).toEqual([]);
    expect(sizeProblems([{ path: 'a.dmg', size: MOST_BYTES + 1 }])).toHaveLength(1);
  });
  it('L29 AC 21: no installer at all fails too', () => {
    expect(sizeProblems([])).toEqual(['There is no installer to measure']);
  });
});

describe('the signing track', () => {
  const all = (platform: 'darwin' | 'win32' | 'linux') =>
    Object.fromEntries(SIGNING_VARIABLES[platform].map((name) => [name, 'x']));
  it('is unsigned without a variable, and that is a complete build', () => {
    for (const platform of ['darwin', 'win32', 'linux'] as const)
      expect(trackOf(platform, {})).toBe('unsigned');
    expect(macSigning({})).toMatchObject({ identity: '-', hardenedRuntime: false });
    expect(windowsSigning({})).toEqual({});
    // Everybody may know this one, so alone it asks for no signature.
    expect(trackOf('linux', { KODA_RELEASE_PUBLIC_KEY: 'x' })).toBe('unsigned');
  });
  it('is signed with all of them and refuses half a set by the names that are absent', () => {
    for (const platform of ['darwin', 'win32', 'linux'] as const)
      expect(trackOf(platform, all(platform))).toBe('signed');
    expect(() => trackOf('win32', { AZURE_TENANT_ID: 'x' })).toThrow('AZURE_CLIENT_SECRET');
    expect(windowsSigning(all('win32'))).toMatchObject({ forceCodeSigning: true });
  });
});
