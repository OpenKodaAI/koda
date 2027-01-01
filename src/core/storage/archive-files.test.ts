import { linkSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tempDir } from '../kernel/testing';
import {
  AGENT_ARCHIVE_LIMITS,
  SKILL_ARCHIVE_LIMITS,
  readValidatedFolder,
  readValidatedZip,
  readZipBytes,
  validateArchiveEntries,
} from './index';
import { writeZip, type ZipSource } from './zip-write';

let dir: ReturnType<typeof tempDir>;
beforeEach(() => (dir = tempDir()));
afterEach(() => dir.cleanup());
const limits = { maxFiles: 3, maxTotalBytes: 7, maxFileBytes: 5 };
const entry = { name: 'a.txt', bytes: Buffer.from('abcde') };

async function zip(entries: ZipSource[]) {
  const path = join(dir.path, 'import.zip');
  await writeZip(path, entries);
  return path;
}

describe('shared checks for agent, skill and document packages', () => {
  it('validates a captured ZIP without reopening its source and preserves owner budgets and cancellation', async () => {
    const path = await zip([entry]);
    const snapshot = readFileSync(path);
    writeFileSync(path, 'changed');
    const signal = new AbortController().signal;
    expect(await readZipBytes(snapshot, signal)).toMatchObject([entry]);
    await expect(
      readZipBytes(snapshot, signal, { ...limits, maxFileBytes: 3 }),
    ).rejects.toMatchObject({ code: 'import.too_large' });
    await expect(readZipBytes(snapshot, AbortSignal.abort())).rejects.toMatchObject({
      code: 'rpc.cancelled',
    });
  });
  it('counts directory entries and rejects too many, oversized or overly compressed files', () => {
    const file = { name: 'a', size: 3, type: 'file' as const };
    const other = { ...file, name: 'b' };
    const folder = { name: 'd/', type: 'directory' as const, size: 0 };
    for (const entries of [
      [file, other, folder, { ...folder, name: 'z/' }],
      [{ ...file, size: 6 }],
      [file, { ...other, size: 5 }],
      [{ ...file, size: 101, compressedSize: 1 }],
    ]) {
      const budget = entries[0]?.size === 101 ? AGENT_ARCHIVE_LIMITS : limits;
      expect(() => validateArchiveEntries(entries, budget)).toThrowError(
        expect.objectContaining({ code: 'import.too_large' }),
      );
    }
    expect(() =>
      validateArchiveEntries([{ ...file, size: 100, compressedSize: 1 }], SKILL_ARCHIVE_LIMITS),
    ).not.toThrow();
  });

  it.each(['../bad', '/x', 'C:/bad', 'a:b', 'aux.txt', 'x\\y', 'e\u0301', 'f /d'])(
    'refuses path %s before staging',
    async (name) => {
      const path = await zip([{ ...entry, name }]);
      await expect(readValidatedZip(path, limits)).rejects.toMatchObject({
        code: 'import.unsafe_path',
      });
    },
  );

  it.each([0o120777, 0o010644, 0o060640])('refuses special mode %i', async (mode) => {
    const path = await zip([{ ...entry, mode }]);
    await expect(readValidatedZip(path, limits)).rejects.toMatchObject({
      code: 'import.unsafe_path',
    });
  });

  it.each(['A.TXT', 'a.txt/b', 'A.txt/child'])(
    'rejects case collisions and shadow paths %s',
    async (name) => {
      const path = await zip([entry, { name, bytes: Buffer.from('1') }]);
      await expect(readValidatedZip(path, limits)).rejects.toMatchObject({
        code: 'import.invalid',
      });
    },
  );

  it('retains validated bytes and script metadata and checks cancellation', async () => {
    const path = await zip([{ ...entry, mode: 0o100755 }]);
    expect(await readValidatedZip(path, limits)).toEqual([{ ...entry, mode: 0o100755 }]);
    await expect(readValidatedZip(path, limits, AbortSignal.abort())).rejects.toMatchObject({
      code: 'rpc.cancelled',
    });
  });

  it('rejects changed data and alternate local names even when the central directory is safe', async () => {
    const path = await zip([entry]);
    const bytes = readFileSync(path);
    bytes.write('X', 30 + entry.name.length);
    writeFileSync(path, bytes);
    await expect(readValidatedZip(path, limits)).rejects.toMatchObject({ code: 'import.invalid' });
    bytes.write('a', 30 + entry.name.length);
    bytes.write('../xx', 30);
    writeFileSync(path, bytes);
    await expect(readValidatedZip(path, limits)).rejects.toMatchObject({
      code: 'import.unsafe_path',
    });
  });

  it('reads a bounded folder with relative paths and rejects hard links outside it', async () => {
    const folder = join(dir.path, 'skill');
    mkdirSync(join(folder, 'scripts'), { recursive: true });
    const file = join(folder, 'scripts', 'a');
    writeFileSync(file, entry.bytes);
    expect(await readValidatedFolder(folder, limits)).toMatchObject([
      { name: 'scripts/a', bytes: entry.bytes },
    ]);
    linkSync(file, join(dir.path, 'outside'));
    await expect(readValidatedFolder(folder, limits)).rejects.toMatchObject({
      code: 'import.unsafe_path',
    });
  });
});
