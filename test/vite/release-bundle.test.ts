import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as z from 'zod';
import { stage } from '../../scripts/package/hooks';
import {
  BUNDLES,
  TEST_BUILD_MARKER,
  releaseBundleProblems,
  testBuildMarker,
} from '../../scripts/release-bundle';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function outDir(testBundles: readonly string[] = []): string {
  const dir = mkdtempSync(join(tmpdir(), 'koda-out-'));
  dirs.push(dir);
  for (const bundle of BUNDLES) {
    mkdirSync(join(dir, bundle));
    writeFileSync(join(dir, bundle, 'index.js'), '// bundle\n');
    if (testBundles.includes(bundle)) writeFileSync(join(dir, bundle, TEST_BUILD_MARKER), 'test');
  }
  return dir;
}

function emitted(mode: string): string[] {
  const files: string[] = [];
  testBuildMarker(mode).generateBundle.call({ emitFile: (file) => files.push(file.fileName) });
  return files;
}

describe('release package guard (L28 AC 12)', () => {
  it('passes a complete release build', () => {
    expect(releaseBundleProblems(outDir())).toEqual([]);
  });

  it('refuses a test build, or a mix of test and release bundles', () => {
    expect(releaseBundleProblems(outDir(['main']))).toEqual(['main: test build']);
    expect(releaseBundleProblems(outDir(BUNDLES))).toEqual([
      'main: test build',
      'preload: test build',
      'renderer: test build',
    ]);
  });

  it('refuses a missing bundle', () => {
    const dir = outDir();
    rmSync(join(dir, 'preload'), { recursive: true });
    expect(releaseBundleProblems(dir)).toEqual(['preload: missing']);
  });

  it('marks test-mode bundles only', () => {
    expect(emitted('test')).toEqual([TEST_BUILD_MARKER]);
    expect(emitted('production')).toEqual([]);
    expect(emitted('development')).toEqual([]);
  });

  it('`pnpm package` builds first and names the configuration', () => {
    const pkg = z
      .object({ scripts: z.record(z.string(), z.string()), build: z.undefined().optional() })
      .parse(JSON.parse(readFileSync(resolve(import.meta.dirname, '../../package.json'), 'utf8')));
    expect(pkg.scripts['package']).toBe(
      'electron-vite build && node scripts/build-pwa.mjs && electron-builder --config electron-builder.config.ts --publish never',
    );
  });
});

describe('the step before packing (`scripts/package/hooks.ts`)', () => {
  const project = (testBundles: readonly string[]) => {
    const root = mkdtempSync(join(tmpdir(), 'koda-project-'));
    dirs.push(root);
    const out = outDir(testBundles);
    mkdirSync(join(root, 'out'));
    for (const bundle of BUNDLES) {
      mkdirSync(join(root, 'out', bundle));
      writeFileSync(
        join(root, 'out', bundle, 'index.js'),
        readFileSync(join(out, bundle, 'index.js')),
      );
      if (testBundles.includes(bundle))
        writeFileSync(join(root, 'out', bundle, TEST_BUILD_MARKER), 'test');
    }
    return root;
  };

  const target = { platform: 'linux', arch: 'x64' } as const;

  it('refuses a test build even when electron-builder is called directly', () => {
    expect(() => stage(project(['main']), target, '1.2.3', {})).toThrow(
      /Refusing to package: .*main: test build/,
    );
  });

  it('lets a release build through to the check of its parts', () => {
    expect(() => stage(project([]), target, '1.2.3', {})).toThrow('The package is missing');
  });
});
