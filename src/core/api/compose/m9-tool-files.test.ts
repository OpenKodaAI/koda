import { expect, it } from 'vitest';
import { cleanName } from './m9-tool-files';

it.each([
  ['report.pdf', 'report.pdf'],
  ['Relatório final.pdf', 'Relatório final.pdf'],
  ['../../etc/passwd.txt', 'passwd.txt'],
  ['..\\..\\Startup\\run.txt', 'run.txt'],
  ['/etc/cron.txt', 'cron.txt'],
  ['..', 'download'],
  ['', 'download'],
  ['.bashrc', 'bashrc'],
  ['a\u0000b\n.txt', 'ab.txt'],
  // Shown from right to left, this name ends in "exe.txt".
  ['photo\u202etxt.exe', 'phototxt.exe'],
  ['a:b?.txt', 'a_b_.txt'],
  ['notes.txt. . ', 'notes.txt'],
  ['CON.txt', 'download-CON.txt'],
  ['nul', 'download-nul'],
])('R4590: the server names %j and Koda saves %j', (given, kept) => {
  expect(cleanName(given)).toBe(kept);
});

it('R4590: a name of any length fits a file system and keeps its ending', () => {
  const name = cleanName(`${'é'.repeat(4_000)}.pdf`);
  expect(Buffer.byteLength(name)).toBeLessThanOrEqual(200);
  expect(name).toMatch(/^é+\.pdf$/);
  expect(Buffer.byteLength(cleanName(`a.${'x'.repeat(4_000)}`))).toBeLessThanOrEqual(200);
});
