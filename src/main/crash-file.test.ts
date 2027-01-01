import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CRASH_LOG_LINES, LineRing, writeCrashFile } from './crash-file';

describe('crash file (L01 §2)', () => {
  it('keeps the last 200 lines across chunk boundaries', () => {
    const ring = new LineRing();
    for (let i = 0; i < 250; i++) ring.push(`line ${i}\n`);
    ring.push('split ');
    ring.push('line\nlast');
    const lines = ring.snapshot();
    expect(lines).toHaveLength(CRASH_LOG_LINES);
    expect(lines.at(-2)).toBe('split line');
    expect(lines.at(-1)).toBe('last');
    expect(lines[0]).toBe('line 52');
  });

  it('writes crash/core-<ts>.json with mode 0600 holding the lines and the exit', () => {
    const dir = mkdtempSync(join(tmpdir(), 'koda-crash-'));
    try {
      const crash = join(dir, 'crash');
      const file = writeCrashFile(crash, {
        at: Date.UTC(2026, 11, 11, 10, 0, 0),
        exitCode: null,
        signal: null,
        state: 'running',
        lines: ['{"msg":"a"}'],
      });
      expect(readdirSync(crash)).toEqual(['core-20261211T100000000Z.json']);
      if (process.platform !== 'win32') {
        expect(statSync(file).mode & 0o777).toBe(0o600);
        expect(statSync(crash).mode & 0o777).toBe(0o700);
      }
      expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({
        exitCode: null,
        state: 'running',
        lines: ['{"msg":"a"}'],
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
