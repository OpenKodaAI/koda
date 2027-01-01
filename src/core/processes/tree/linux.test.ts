import * as fs from 'node:fs';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { linuxProbe } from './linux';

vi.mock('node:fs', { spy: true });

/** `/proc` of a machine with 16 KiB pages and 250 ticks per second. */
const PAGE = 16_384;
const TICKS = 250;

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'koda-proc-'));
  mkdirSync(join(root, 'self'));
  const aux = Buffer.alloc(48);
  aux.writeBigUInt64LE(6n, 0);
  aux.writeBigUInt64LE(BigInt(PAGE), 8);
  aux.writeBigUInt64LE(17n, 16);
  aux.writeBigUInt64LE(BigInt(TICKS), 24);
  writeFileSync(join(root, 'self', 'auxv'), aux);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function add(pid: number, parent: number, name: string, pages: number, ticks = 0, started = 1_000) {
  mkdirSync(join(root, String(pid)));
  const zeros = (count: number) => Array.from({ length: count }, () => '0');
  const fields = ['S', parent, ...zeros(9), ticks, 0, ...zeros(6), started, ...zeros(4)];
  writeFileSync(join(root, String(pid), 'stat'), `${pid} (${name}) ${fields.join(' ')}\n`);
  writeFileSync(join(root, String(pid), 'statm'), `9999 ${pages} 1 1 0 1 0\n`);
}

describe('processes of Linux (L22 §5.3)', () => {
  it('L22 AC 9: reads the Core, a CLI child and the grandchild of a shell from /proc', async () => {
    add(1, 0, 'init', 900);
    add(100, 1, 'koda (core)', 10, TICKS);
    add(200, 100, 'claude', 20, TICKS / 2);
    add(300, 1, 'bash', 1);
    add(301, 300, 'node', 30);
    add(302, 301, 'vite', 5);
    add(400, 1, 'other', 700);
    const rows = await linuxProbe(root).tree([100, 300], new AbortController().signal);
    expect(rows).toEqual([
      { pid: 100, parentPid: 1, bytes: 10 * PAGE, cpuMs: 1_000, name: 'koda (core)' },
      { pid: 300, parentPid: 1, bytes: PAGE, cpuMs: 0, name: 'bash' },
      { pid: 200, parentPid: 100, bytes: 20 * PAGE, cpuMs: 500, name: 'claude' },
      { pid: 301, parentPid: 300, bytes: 30 * PAGE, cpuMs: 0, name: 'node' },
      { pid: 302, parentPid: 301, bytes: 5 * PAGE, cpuMs: 0, name: 'vite' },
    ]);
  });

  it('L22 §8: opens the memory file of its own processes and of no other', async () => {
    add(100, 1, 'core', 10);
    add(200, 100, 'claude', 20);
    for (let pid = 1_000; pid < 1_200; pid += 1) add(pid, 1, 'other', 5);
    vi.mocked(fs.readFileSync).mockClear();
    const rows = await linuxProbe(root).tree([100], new AbortController().signal);
    expect(rows.map(({ bytes }) => bytes)).toEqual([10 * PAGE, 20 * PAGE]);
    const read = vi.mocked(fs.readFileSync).mock.calls.map(([path]) => String(path));
    expect(read.filter((path) => path.endsWith('statm'))).toHaveLength(2);
    expect(read).toHaveLength(1 + 202 + 2);
  });

  it('skips a process that ended during the pass and one that only looks like a child', async () => {
    add(100, 1, 'core', 10, 0, 5_000);
    // The parent of this one ended before the Core took its number.
    add(200, 100, 'old', 20, 0, 4_000);
    mkdirSync(join(root, '201'));
    const rows = await linuxProbe(root).tree([100, 999], new AbortController().signal);
    expect(rows.map(({ pid }) => pid)).toEqual([100]);
  });

  it('stops when the pass is cancelled', async () => {
    add(100, 1, 'core', 10);
    await expect(linuxProbe(root).tree([100], AbortSignal.abort())).rejects.toThrow();
  });
});
