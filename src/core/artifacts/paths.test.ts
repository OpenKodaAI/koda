import { test, expect } from 'vitest';
import { join } from 'node:path';
import { tempDir } from '../kernel/testing';
import { realpathAll } from '../guardrails';
import { sameOutput, skipName, confined, relativePath } from './paths';

test('L14 AC 19: refuses hidden and dependency paths before disk access', () => {
  for (const part of [
    '.git',
    'build',
    'node_modules',
    'dist',
    '.cache',
    'target',
    'venv',
    '__pycache__',
    'temporary.tmp',
    'file.crdownload',
    '~$book.xlsx',
  ])
    expect(skipName(part)).toBe(true);
  expect(skipName('node_modules_readme.md')).toBe(false);
});
test('L14 AC 28: rejects sibling traversal and nonportable path segments before resolving a file', () => {
  const dir = tempDir();
  try {
    const output = join(dir.path, 'out');
    expect(confined(output, 'sub/docs.md')).toBe(join(output, 'sub', 'docs.md'));
    expect(relativePath(output, join(output, 'sub', 'docs.md'))).toBe('sub/docs.md');
    for (const path of [
      '../out/name.md',
      'a/../../name.md',
      'a\\..\\secret',
      'CON.txt',
      'foo/bar.',
      '/tmp/a',
      'D:/dir/a',
      '/path/../x',
    ])
      expect(() => confined(output, path)).toThrow();
  } finally {
    dir.cleanup();
  }
});

test('L08 §5.11: only native separators may differ between real output and policy paths', () => {
  const native = 'C:\\Users\\Koda Example\\Store';
  const policy = realpathAll([native], { flavour: 'win32', realpath: () => native })[0]!;
  expect(policy).toBe('C:/Users/Koda Example/Store');
  expect(sameOutput(native, policy, '\\')).toBe(true);
  expect(sameOutput(native + '2', policy, '\\')).toBe(false);
  expect(sameOutput(undefined, policy, '\\')).toBe(false);
  expect(sameOutput('/var/store\\notes', '/var/store/notes', '/')).toBe(false);
  expect(sameOutput('/var/Store', '/var/store', '/')).toBe(false);
});
