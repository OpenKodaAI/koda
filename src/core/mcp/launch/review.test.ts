import { writeFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { tempDir } from '../../kernel/testing';
import { normalizeLaunch, binaryPins, runsShell, npmShim } from './review';

it('L15 AC 1 converts npx only at review and keeps the package argv', () => {
  expect(
    normalizeLaunch({ kind: 'binary', command: 'npx' }, ['-y', '@org/pkg@1.2.3', '--', 'abc']),
  ).toEqual({ launch: { kind: 'npm', name: '@org/pkg', version: '1.2.3' }, args: ['--', 'abc'] });
  expect(normalizeLaunch({ kind: 'binary', command: 'uvx' }, ['example==2.0'])).toEqual({
    launch: { kind: 'pypi', name: 'example', version: '2.0' },
    args: [],
  });
  expect(() => normalizeLaunch({ kind: 'binary', command: 'npx' }, ['--package=evil'])).toThrow();
});
it('L15 AC 2 identifies shell commands and the program behind a shim of npm', () => {
  expect(runsShell('/bin/bash', ['-c', 'echo ok'])).toBe(true);
  expect(runsShell('pwsh.exe', ['-Command', 'test'])).toBe(true);
  expect(
    npmShim(
      'C:\\npm\\tool.cmd',
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" "%dp0%\\node_modules\\tool\\index.js" %*',
    ),
  ).toBe('C:\\npm\\node_modules\\tool\\index.js');
  expect(npmShim('x.cmd', 'echo %*')).toBeUndefined();
});
it('L15 AC 24 pins an argv script and detects new content or replacement through a link', async ({
  onTestFinished,
}) => {
  const dir = tempDir();
  onTestFinished(dir.cleanup);
  const file = join(dir.path, 'script.js');
  await writeFile(file, 'test');
  const pins = () => binaryPins(process.execPath, ['script.js', '--flag'], dir.path);
  const before = await pins();
  expect(before.files).toHaveLength(1);
  await writeFile(file, 'other');
  expect(await pins()).not.toEqual(before);
  if (process.platform === 'win32') return;
  await symlink(file, join(dir.path, 'link.js'));
  expect((await binaryPins(process.execPath, ['link.js'], dir.path)).files).toEqual(
    (await pins()).files,
  );
});
