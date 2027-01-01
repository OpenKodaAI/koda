import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { scripts } from '../../package.json';

const root = resolve(import.meta.dirname, '../..');

it('L30 AC 22: the Core typecheck rejects explicit undefined on an optional property', () => {
  // Without a name the script checks every project it lists.
  expect(scripts.typecheck).toBe('node scripts/typecheck.mjs');
  expect(readFileSync(join(root, 'scripts/typecheck.mjs'), 'utf8')).toMatch(/ALL = \[.*'core'/);

  // The options of the Core on a file of its own. A concurrent build must never see a broken file.
  const dir = mkdtempSync(join(tmpdir(), 'koda-typecheck-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(
    join(dir, 'fixture.ts'),
    'type Input = { id?: string };\nexport const valid: Input = {};\nexport const invalid: Input = { id: undefined };',
  );
  writeFileSync(
    join(dir, 'tsconfig.json'),
    JSON.stringify({
      extends: join(root, 'tsconfig.core.json'),
      compilerOptions: { types: [], noEmit: true },
      include: [],
      files: ['fixture.ts'],
    }),
  );
  const compiler = createRequire(import.meta.url)
    .resolve('typescript-native/package.json')
    .replace(/package\.json$/, 'bin/tsc');
  const done = spawnSync(process.execPath, [compiler, '--pretty', 'false', '-p', dir], {
    encoding: 'utf8',
  });
  expect(done.stdout.match(/error TS\d+/g)).toEqual(['error TS2375']);
  expect(done.stdout).toContain('fixture.ts(3,14)');
  expect(done.status).not.toBe(0);
});

it('L30 AC 23: the test script selects both projects and the Core runs in Node', () => {
  expect(scripts.test).toMatch(/\bvitest\s+run\b/);
  expect(scripts.test).toContain('--project node');
  expect(scripts.test).toContain('--project web');
  expect(globalThis).not.toHaveProperty('window');
  expect(process.versions.node).toBeTruthy();
});
