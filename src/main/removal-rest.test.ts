import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { finishWipe } from './removal-rest';

const made: string[] = [];
afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

function folder(marker?: unknown) {
  const dir = mkdtempSync(join(tmpdir(), 'koda-rest-'));
  made.push(dir);
  mkdirSync(join(dir, 'logs'));
  for (const name of ['koda.db', 'koda.db-wal', 'koda.lock', 'koda.lock.json', 'logs/core.log'])
    writeFileSync(join(dir, name), 'x');
  // Of Chromium, which main holds open, and of nobody that Koda knows.
  for (const name of ['Preferences', 'koda.dbx', 'catalogs']) writeFileSync(join(dir, name), 'x');
  if (marker !== undefined)
    writeFileSync(
      join(dir, 'koda.replace.json'),
      typeof marker === 'string' ? marker : JSON.stringify(marker),
    );
  return dir;
}

describe('what a wipe leaves for the next start', () => {
  it('L29 AC 20: goes when the wipe is done, and only what Koda has made', () => {
    const dir = folder({ op: 'wipe', phase: 'done', results: [] });
    expect(finishWipe(dir)).toBe(true);
    expect(readdirSync(dir).sort()).toEqual(['Preferences', 'catalogs', 'koda.dbx']);
  });

  it('L29 AC 20: stays, with the database, when no wipe was finished', () => {
    const markers = [
      undefined,
      'cut {',
      { op: 'wipe', phase: 'started' },
      { op: 'restore', phase: 'done' },
    ];
    for (const marker of markers) {
      const dir = folder(marker);
      const before = readdirSync(dir).sort();
      expect(finishWipe(dir)).toBe(false);
      expect(readdirSync(dir).sort()).toEqual(before);
    }
    expect(finishWipe(join(tmpdir(), 'koda-rest-nowhere'))).toBe(false);
    expect(existsSync(join(tmpdir(), 'koda-rest-nowhere'))).toBe(false);
  });
});
