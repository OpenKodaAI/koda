import { expect, it } from 'vitest';
import { inJob, windowsProgram } from './job';

const there = (...files: string[]) => {
  const all = new Set(files.map((file) => file.toLowerCase()));
  return (file: string) => all.has(file.toLowerCase());
};

it('finds a program as Windows does, but only in full paths and never in the current folder', () => {
  const env = { Path: String.raw`tools;"C:\Program Files\git\cmd";C:\Windows` };
  const exists = there(
    String.raw`C:\Program Files\git\cmd\git.exe`,
    String.raw`C:\Windows\more.com`,
    String.raw`tools\git.exe`,
  );
  expect(windowsProgram('git', env, exists)).toBe(String.raw`C:\Program Files\git\cmd\git.exe`);
  expect(windowsProgram('more.com', env, exists)).toBe(String.raw`C:\Windows\more.com`);
  expect(windowsProgram(String.raw`C:\Windows\more`, env, exists)).toBe(
    String.raw`C:\Windows\more.com`,
  );
  expect(windowsProgram('none', env, exists)).toBeUndefined();
  expect(windowsProgram(String.raw`tools\git.exe`, env, exists)).toBeUndefined();
});

it('leaves a batch file to Node, which refuses it', () => {
  const file = String.raw`C:\x\npm.cmd`;
  for (const name of [file, file + '.', file + ' ', 'npm.cmd', String.raw`C:\x\npm.BAT`])
    expect(windowsProgram(name, { PATH: String.raw`C:\x` }, there(name, file))).toBeUndefined();
});

it('L01 AC 18: puts the helper and the number of the Core before the command', () => {
  const file = String.raw`C:\a b\x.exe`;
  const launch = { command: file, args: ['1 2'], env: {} };
  expect(inJob('w.exe', 42, launch, false, there(file))).toEqual({
    command: 'w.exe',
    argv0: 'koda-winsup',
    args: ['own', '42', file, '1 2'],
  });
  // Written as Windows wants it, the name of the program needs its own quotes.
  expect(inJob('w.exe', 42, launch, true, there(file))?.args[2]).toBe(`"${file}"`);
  expect(inJob('w.exe', 42, launch, false, there())).toBeUndefined();
});
