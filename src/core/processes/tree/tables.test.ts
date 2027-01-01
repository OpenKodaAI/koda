import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { realClock } from '../../kernel';
import { testKernel } from '../../kernel/testing';
import type { ProbeResult, ProbeRunner } from '../ports';
import { createProcessProbe } from './index';
import { macosProbe, parsePs } from './macos';
import { MAX_TREE, selectTree } from './select';
import { parseRows, windowsProbe, type StartSampler } from './windows';

const signal = new AbortController().signal;
const answer = (exitCode: number | null, stdout: string): ProbeResult => ({
  exitCode,
  stdout,
  stderr: '',
  notFound: false,
});
const PS = `    1     0  12000   3:25.12 launchd
  100     1 150000   0:01.50 Koda Helper
  200   100  80000   1:02:03 claude
  300   100   2000 2-00:00:01.25 zsh
  not a row
`;

describe('processes of macOS (L22 §5.3)', () => {
  it('reads names with spaces and every form of the processor time', () => {
    expect(parsePs(PS)).toEqual([
      expect.objectContaining({ pid: 1, parentPid: 0, bytes: 12_288_000, cpuMs: 205_120 }),
      expect.objectContaining({ pid: 100, name: 'Koda Helper', cpuMs: 1_500 }),
      expect.objectContaining({ pid: 200, name: 'claude', cpuMs: 3_723_000 }),
      expect.objectContaining({ pid: 300, name: 'zsh', cpuMs: 172_801_250 }),
    ]);
  });

  it('gives the tree of the Core, and fails when ps does', async () => {
    const run = vi.fn<ProbeRunner['run']>();
    run.mockResolvedValueOnce(answer(0, PS));
    const probe = macosProbe({ run });
    expect((await probe.tree([100], signal)).map(({ pid }) => pid)).toEqual([100, 200, 300]);
    run.mockResolvedValueOnce(answer(null, ''));
    await expect(probe.tree([100], signal)).rejects.toMatchObject({ code: 'core.internal' });
  });
});

describe('the tree', () => {
  it('ends with a loop in the table and keeps at most 2,000 processes', () => {
    const row = { bytes: 1, cpuMs: 0, name: 'x', startedAt: null };
    expect(
      selectTree(
        [
          { ...row, pid: 1, parentPid: 2 },
          { ...row, pid: 2, parentPid: 1 },
        ],
        [1],
      ),
    ).toHaveLength(2);
    const many = Array.from({ length: 5_000 }, (_, i) => ({ ...row, pid: i + 1, parentPid: i }));
    expect(selectTree(many, [1])).toHaveLength(MAX_TREE);
  });
});

/** Speaks the protocol of the PowerShell script: `ready`, then one line for each question. */
const speaker = (answer: string): StartSampler =>
  function start() {
    return spawn(
      process.execPath,
      [
        '-e',
        `console.log('ready');process.stdin.on('data',()=>{${answer}});process.stdin.on('end',()=>process.exit())`,
      ],
      { stdio: 'pipe' },
    );
  };
const ROWS = JSON.stringify([
  [100, 1, 4_096, 25_000_000, 1_000, 'koda.exe'],
  [200, 100, 8_192, 0, 2_000, 'claude.exe'],
  // The number of its parent went to a younger process.
  [300, 100, 8_192, 0, 500, 'old.exe'],
  [400, 1, 8_192, 0, 0, 'other.exe'],
]);

describe('processes of Windows (L22 §5.3, R4412)', () => {
  it('reads the processor time in ms and an unknown start', () => {
    expect(parseRows('[[4,0,16,10000,0,"System"]]')).toEqual([
      { pid: 4, parentPid: 0, bytes: 16, cpuMs: 1, startedAt: null, name: 'System' },
    ]);
    expect(() => parseRows('null')).toThrow();
  });

  it('asks one process for every pass and ends it', async () => {
    const start = vi.fn(speaker(`console.log(${JSON.stringify(ROWS)})`));
    const probe = windowsProbe({ clock: realClock, systemRoot: 'C:\\Windows', start });
    await probe.open(signal);
    await probe.open(signal);
    for (let i = 0; i < 2; i++)
      expect(await probe.tree([100], signal)).toEqual([
        { pid: 100, parentPid: 1, bytes: 4_096, cpuMs: 2_500, name: 'koda.exe' },
        { pid: 200, parentPid: 100, bytes: 8_192, cpuMs: 0, name: 'claude.exe' },
      ]);
    expect(start).toHaveBeenCalledOnce();
    const child = start.mock.results[0]?.value as ReturnType<StartSampler>;
    const ended = once(child, 'exit');
    probe.close();
    await ended;
    await expect(probe.tree([100], signal)).rejects.toMatchObject({ code: 'core.internal' });
  });

  it('starts again after it ended by itself, and never reads a late answer', async () => {
    const { clock } = testKernel();
    const start = vi.fn(speaker('0'));
    const probe = windowsProbe({ clock, systemRoot: 'C:\\Windows', start });
    await probe.open(signal);
    const pass = expect(probe.tree([100], signal)).rejects.toMatchObject({ code: 'core.internal' });
    clock.advance(5_000);
    await pass;
    await probe.open(signal);
    expect(start).toHaveBeenCalledTimes(2);
    probe.close();
  });
});

it('L22 §5.3: reads the real table of this system', async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  await once(child, 'spawn');
  const run: ProbeRunner['run'] = async (command, args) => {
    const found = spawn(command, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    let stdout = '';
    found.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    const [exitCode] = (await once(found, 'close')) as [number | null];
    return answer(exitCode, stdout);
  };
  const probe = createProcessProbe({
    platform: process.platform,
    clock: realClock,
    runner: { run },
    env: process.env,
  });
  try {
    await probe.open(signal);
    const rows = await probe.tree([process.pid], signal);
    expect(rows[0]).toMatchObject({ pid: process.pid });
    expect(rows[0]?.bytes).toBeGreaterThan(1_000_000);
    expect(rows[0]?.cpuMs).toBeGreaterThan(0);
    const found = rows.find(({ pid }) => pid === child.pid);
    expect(found).toMatchObject({ parentPid: process.pid });
    expect(found?.name).toMatch(/^node/i);
  } finally {
    probe.close();
    child.kill();
  }
}, 60_000);
