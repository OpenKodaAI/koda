import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readTarGz, readZip, tarGz, zip, type Entry } from '../../scripts/host-bundle/archive';

const LONG = 'app/node_modules/' + 'a'.repeat(90) + '/' + 'b'.repeat(90) + '.js';
const entries: Entry[] = [
  { path: 'bin/node', data: Buffer.from('program'), executable: true },
  { path: 'app/core-cli.js', data: Buffer.alloc(1_500, 'x'), executable: false },
  { path: LONG, data: Buffer.from('í'), executable: false },
  { path: 'app/empty.json', data: Buffer.alloc(0), executable: false },
];
const AT = 1_700_000_000;

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'koda-bundle-'));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

describe.each([
  { kind: 'tar.gz', write: tarGz, read: readTarGz },
  { kind: 'zip', write: zip, read: readZip },
])('a $kind of the Core for a host (L29 §5.6)', ({ write, read }) => {
  it('has the same bytes for the same files in any order', () => {
    const one = write(entries, AT);
    expect(write([...entries].reverse(), AT).equals(one)).toBe(true);
    expect(write(entries, AT + 2).equals(one)).toBe(false);
  });

  it('gives back each file, its content and its right to run', () => {
    const found = read(write(entries, AT));
    expect(found.map(({ path }) => path)).toEqual(entries.map(({ path }) => path).sort());
    for (const entry of entries)
      expect(found.find(({ path }) => path === entry.path)).toEqual({ ...entry, kind: 'file' });
  });
});

it.skipIf(process.platform === 'win32')('is an archive that `tar` of a host unpacks', () => {
  const archive = join(folder, 'core.tar.gz');
  writeFileSync(archive, tarGz(entries, AT));
  execFileSync('tar', ['-xzf', archive, '-C', folder]);
  expect(readFileSync(join(folder, LONG), 'utf8')).toBe('í');
  expect(statSync(join(folder, 'bin/node')).mode & 0o777).toBe(0o755);
  expect(statSync(join(folder, 'app/core-cli.js')).mode & 0o777).toBe(0o644);
  expect(statSync(join(folder, 'bin/node')).mtimeMs).toBe(AT * 1_000);
});

it('refuses a name that the archive cannot hold', () => {
  const path = 'x'.repeat(101);
  expect(() => tarGz([{ path, data: Buffer.alloc(1), executable: false }], AT)).toThrow('too long');
});
