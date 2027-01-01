/**
 * Keeps test builds out of a release package (L28 AC 12). Test builds (`electron-vite build --mode
 * test`, used by `test:contract:real` and `e2e:electron`) write into the same `out/` as release
 * builds, and electron-builder packages `out/**` as it finds it. So every test-mode bundle carries
 * a marker file, and `pnpm package` runs this check between the build and electron-builder:
 *
 *   node --experimental-strip-types scripts/release-bundle.ts [outDir]
 *
 * It fails when a bundle is missing or any bundle holds the marker. Searching the output for
 * `KODA_TEST_PROVIDER_BASE` or `kodaTestRpc` would not work: release bundles keep those names in
 * comments and in code that `__KODA_TEST_HOOKS__ = false` leaves inert. Node built-ins only.
 */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const TEST_BUILD_MARKER = 'koda-test-build.txt';

/** The bundles electron-vite writes, one per section of `electron.vite.config.ts`. */
export const BUNDLES = ['main', 'preload', 'renderer'] as const;

/** A Rollup plugin that writes the marker into a bundle built in test mode, and nothing else. */
export function testBuildMarker(mode: string) {
  return {
    name: 'koda-test-build-marker',
    generateBundle(this: {
      emitFile(file: { type: 'asset'; fileName: string; source: string }): void;
    }) {
      if (mode !== 'test') return;
      this.emitFile({
        type: 'asset',
        fileName: TEST_BUILD_MARKER,
        source: 'Built with --mode test: test hooks are on. Never package this bundle.\n',
      });
    },
  };
}

/** What stops `outDir` from being packaged; empty when it is a complete release build. */
export function releaseBundleProblems(outDir: string): string[] {
  const problems: string[] = [];
  for (const bundle of BUNDLES) {
    const dir = join(outDir, bundle);
    if (!existsSync(dir)) problems.push(`${bundle}: missing`);
    else if (existsSync(join(dir, TEST_BUILD_MARKER))) problems.push(`${bundle}: test build`);
  }
  return problems;
}

const invoked =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invoked) {
  const outDir = resolve(process.argv[2] ?? 'out');
  const problems = releaseBundleProblems(outDir);
  if (problems.length > 0) {
    console.error(`Not a release build (${outDir}): ${problems.join(', ')}. Run \`pnpm build\`.`);
    process.exit(1);
  }
}
