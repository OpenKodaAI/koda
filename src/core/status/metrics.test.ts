import { describe, expect, it } from 'vitest';
import { measure, type MetricsInput } from './metrics';
import { CORE_PID, MIB, electron, process } from './testing';

const base: MetricsInput = {
  at: 10_000,
  corePid: CORE_PID,
  cores: 4,
  electron: null,
  tree: [],
  owners: [],
  previous: null,
};
const input = (over: Partial<MetricsInput>): MetricsInput => ({ ...base, ...over });
const app = electron([
  [1, 'Browser', 200, 1],
  [2, 'GPU', 100, 0],
  [3, 'Tab', 300, 10],
  [CORE_PID, 'Utility', 150, 5],
]).processes;

describe('process metrics (L22 §5.3)', () => {
  it('L22 AC 9: memory is the sum of Electron and the descendants, each in its category', () => {
    const { metrics } = measure(
      input({
        electron: app,
        tree: [
          process(CORE_PID, 1, 999),
          process(200, CORE_PID, 80, 0, 'claude'),
          process(201, 200, 20, 0, 'rg'),
          process(300, 9, 5, 0, 'zsh'),
          process(301, 300, 45, 0, 'vite'),
          process(400, CORE_PID, 7, 0, 'git'),
          process(500, CORE_PID, 3, 0, 'mystery'),
        ],
        owners: [
          { pid: 200, owner: 'runtime' },
          { pid: 300, owner: 'terminal' },
          { pid: 400, owner: 'git' },
        ],
      }),
    );
    expect(metrics.memoryBytes).toBe((750 + 80 + 20 + 5 + 45 + 7 + 3) * MIB);
    expect(
      Object.fromEntries(metrics.processes.map((p) => [p.category, [p.bytes / MIB, p.count]])),
    ).toEqual({
      main: [300, 2],
      renderer: [300, 1],
      core: [160, 3],
      agents: [100, 2],
      terminals: [50, 2],
    });
    expect(metrics.rows.map(({ name, category }) => [name, category])).toEqual([
      ['Tab', 'renderer'],
      ['Browser', 'main'],
      ['core', 'core'],
      ['GPU', 'main'],
      ['runtime', 'agents'],
      ['vite', 'terminals'],
      ['rg', 'agents'],
      ['git', 'core'],
      ['terminal', 'terminals'],
      ['mystery', 'core'],
    ]);
  });

  it('L22 AC 10: four cores that Electron keeps at 250% stay within 100', () => {
    const busy = electron([
      [1, 'Browser', 10, 250],
      [3, 'Tab', 10, 250],
      [CORE_PID, 'Utility', 10, 0],
    ]).processes;
    const { metrics } = measure(input({ electron: busy }));
    expect(metrics.cpuPercent).toBe(100);
    for (const { cpuPercent } of metrics.processes) {
      expect(cpuPercent).toBeGreaterThanOrEqual(0);
      expect(cpuPercent).toBeLessThanOrEqual(100);
    }
  });

  it('L22 AC 24: the categories add up to the total within one point', () => {
    const owners = [
      { pid: 200, owner: 'runtime' as const },
      { pid: 300, owner: 'terminal' as const },
    ];
    const before = [
      process(CORE_PID, 1, 1, 100),
      process(200, CORE_PID, 1, 1_000),
      process(300, 9, 1, 50),
    ];
    const first = measure(input({ electron: app, tree: before, owners }));
    // Nothing to compare the descendants with yet.
    expect(first.metrics.cpuPercent).toBeNull();
    expect(first.metrics.processes.map((p) => [p.category, p.cpuPercent])).toEqual([
      ['main', 1],
      ['renderer', 10],
      ['core', 5],
      ['agents', null],
      ['terminals', null],
    ]);
    const second = measure(
      input({
        at: 12_000,
        electron: app,
        owners,
        previous: first.baseline,
        tree: [
          process(CORE_PID, 1, 1, 100),
          process(200, CORE_PID, 1, 1_800),
          process(300, 9, 1, 130),
          // Started since the last sample.
          process(301, 300, 1, 80),
        ],
      }),
    );
    const parts = second.metrics.processes.map((p) => [p.category, p.cpuPercent]);
    expect(parts).toEqual([
      ['main', 1],
      ['renderer', 10],
      ['core', 5],
      ['agents', 10],
      ['terminals', 2],
    ]);
    expect(second.metrics.cpuPercent).toBeCloseTo(28);
    const total = second.metrics.processes.reduce((sum, p) => sum + (p.cpuPercent ?? 0), 0);
    expect(Math.abs(total - (second.metrics.cpuPercent ?? 0))).toBeLessThanOrEqual(1);
  });

  it('a process with a reused number does not count negative time', () => {
    const previous = { at: 8_000, cpuMs: new Map([[200, 60_000]]) };
    const { metrics } = measure(
      input({ tree: [process(200, CORE_PID, 1, 400)], previous, cores: 1 }),
    );
    expect(metrics.cpuPercent).toBe(20);
  });

  it('an unknown memory of one process makes the sample fail instead of too small', () => {
    const unknown = electron([[1, 'Browser', null, 0]]).processes;
    expect(() => measure(input({ electron: unknown }))).toThrow();
  });

  it('without Electron the Core measures its own tree', () => {
    const { metrics } = measure(input({ tree: [process(CORE_PID, 1, 12)] }));
    expect(metrics.processes).toEqual([
      { category: 'core', bytes: 12 * MIB, count: 1, cpuPercent: null },
    ]);
    expect(metrics.rows[0]?.name).toBe('core');
  });
});
