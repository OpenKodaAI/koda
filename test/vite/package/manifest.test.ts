import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { TARGETS } from '../../../scripts/host-bundle/targets';
import { browserArchives } from '../../../scripts/package/publish/browsers';
import { buildManifest } from '../../../scripts/package/manifest';

const repository = resolve(import.meta.dirname, '../../..');
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const BASE = 'https://releases.koda.invalid/v1.0.0';
const pin = { size: 7, sha256: 'a'.repeat(64) };

/** What a release has on its disk when the first package is made. */
function prepared() {
  const root = mkdtempSync(join(tmpdir(), 'koda-manifest-'));
  roots.push(root);
  const write = (path: string, data: unknown) => {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), JSON.stringify(data));
  };
  write('src/core/db/migrations/20260101000000_first.ts', '');
  mkdirSync(join(root, 'resources'));
  cpSync(
    join(repository, 'resources/managed-runtimes.json'),
    join(root, 'resources/managed-runtimes.json'),
  );
  for (const target of TARGETS)
    write(`out/host/${target}.json`, { file: `koda-core-1.0.0-${target}.tar.gz`, ...pin });
  const who = ['-c', 'user.name=Koda', '-c', 'user.email=test@koda.invalid'];
  execFileSync('git', ['init', '--quiet'], { cwd: root });
  execFileSync('git', [...who, 'commit', '--quiet', '--allow-empty', '-m', 'first'], { cwd: root });
  const made = (env: Record<string, string>) =>
    buildManifest({
      root,
      target: { platform: 'linux', arch: 'x64' },
      version: '1.0.0',
      parts: [],
      missing: [],
      env,
    });
  return { write, made };
}

it('L29 AC 13, 17, 25: the manifest names every bundle, runtime and browser that was prepared', () => {
  const { write, made } = prepared();
  const builds = Object.fromEntries(
    browserArchives(repository).flatMap(({ platforms, revision, url }) =>
      platforms.map((name) => [name, { revision, url, mirrorUrl: `${BASE}/${name}.zip`, ...pin }]),
    ),
  );
  write('resources/browser-builds.json', builds);
  const manifest = made({ KODA_RELEASE_BASE_URL: BASE });
  expect(manifest.coreBundles).toEqual(
    Object.fromEntries(
      TARGETS.map((target) => [
        target,
        { ...pin, url: `${BASE}/koda-core-1.0.0-${target}.tar.gz` },
      ]),
    ),
  );
  expect(manifest.browserBuilds).toEqual(builds);
  expect(Object.keys(builds)).toHaveLength(6);
  const runtimes = new Set(
    manifest.managedRuntimes.map(({ kind, os, arch }) => `${kind} ${os}-${arch}`),
  );
  expect(runtimes.size).toBe(16);
});

it('L29 AC 13, 25: a build that is no release promises nothing that nobody can download', () => {
  const manifest = prepared().made({});
  expect(manifest.coreBundles).toEqual({});
  expect(manifest.browserBuilds).toBeUndefined();
});
