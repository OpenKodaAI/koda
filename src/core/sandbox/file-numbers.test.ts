import type * as NativeFs from 'node:fs';
import {
  lstatSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  type BigIntStats,
  type Stats,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { exactStat, fileIdentity } from './instruction-guard';

/** What Windows adds: the count of how often a place in its file table was used. */
const USES = 40n << 48n;
const host = vi.hoisted(() => ({ first: undefined as bigint | undefined }));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof NativeFs>();
  // Files that were made one after the other have the numbers `USES`, `USES + 1` and so on.
  const lstat = (path: string, options?: { bigint?: boolean }) => {
    const stat = fs.lstatSync(path, { ...options, bigint: true }) as BigIntStats | undefined;
    if (stat === undefined || host.first === undefined) return fs.lstatSync(path, options);
    const number = USES + BigInt(path.at(-1)!);
    const regular = fs.lstatSync(path);
    return options?.bigint
      ? Object.assign(stat, { ino: number, birthtimeMs: host.first })
      : Object.assign(regular, { ino: Number(number), birthtimeMs: Number(host.first) });
  };
  return { ...fs, lstatSync: lstat };
});

function files() {
  const folder = mkdtempSync(join(tmpdir(), 'koda-numbers-'));
  onTestFinished(() => {
    host.first = undefined;
    rmSync(folder, { recursive: true, force: true });
  });
  const made = ['0', '1'].map((name) => join(folder, name));
  for (const path of made) writeFileSync(path, path);
  return made as [string, string];
}
const regular = (path: string): Stats => lstatSync(path);

it('R5416: two files of one moment are two files on Windows, where their numbers are over 2^53', () => {
  const [one, other] = files();
  host.first = 1_700_000_000_000n;
  expect(regular(one).ino).toBe(regular(other).ino);
  const [first, second] = [one, other].map((path) => exactStat(path, regular(path)));
  expect(first && second && fileIdentity(first) !== fileIdentity(second)).toBe(true);
  // The same file is the same one, whoever looks.
  expect(fileIdentity(exactStat(one, regular(one))!)).toBe(
    fileIdentity(lstatSync(one, { bigint: true })),
  );
});

it('R5416: a path that leads to another file by now has no identity', () => {
  const [one, other] = files();
  host.first = 1_700_000_000_000n;
  const seen = { ...regular(one), ino: Number(USES) * 2 } as Stats;
  expect(exactStat(other, seen)).toBeNull();
  rmSync(other);
  expect(exactStat(other, regular(one))).toBeNull();
});

it('R5416: a time that rounds up to the next millisecond is the same time', () => {
  const [one] = files();
  host.first = 1_767_139_200_123n;
  const stat = regular(one);
  const rounded = Object.assign(stat, { birthtimeMs: 1_767_139_200_124 });
  const exact = exactStat(one, rounded);
  expect(exact && fileIdentity(exact)).toBe(fileIdentity(lstatSync(one, { bigint: true })));
});
