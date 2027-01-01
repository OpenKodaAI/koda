import { describe, expect, it } from 'vitest';
import { createAppMetrics, type ElectronProcess } from './app-metrics';
import { FakeMainClock } from './fake-core.test-support';

const process = (
  pid: number,
  cpuSeconds: number | undefined,
  over: Partial<ElectronProcess> = {},
): ElectronProcess => ({
  pid,
  type: 'Tab',
  creationTime: 1,
  cpuSeconds,
  workingSetKib: 1_024,
  ...over,
});

function setup() {
  const clock = new FakeMainClock();
  const state = { rows: [] as ElectronProcess[], online: true };
  const sample = createAppMetrics({
    clock,
    cores: 4,
    read: () => state.rows,
    online: () => state.online,
  });
  const shares = () => sample().processes.map(({ cpuPercent }) => cpuPercent);
  return { clock, state, sample, shares };
}

describe('Electron process metrics (L22 §5.3)', () => {
  it('gives bytes, and no share before there is something to compare with', () => {
    const { state, sample } = setup();
    state.rows = [process(7, 3, { type: 'Browser' })];
    state.online = false;
    expect(sample()).toEqual({
      processes: [{ pid: 7, type: 'Browser', memoryBytes: 1_048_576, cpuPercent: null }],
      online: false,
    });
  });

  it('counts one busy core of four as 25', () => {
    const { clock, state, shares } = setup();
    state.rows = [process(7, 3), process(8, 1)];
    shares();
    clock.advance(2_000);
    state.rows = [process(7, 5), process(8, 1)];
    expect(shares()).toEqual([25, 0]);
  });

  it('counts a new process, and one that got an old number, from its start', () => {
    const { clock, state, shares } = setup();
    state.rows = [process(7, 100)];
    shares();
    clock.advance(1_000);
    state.rows = [process(7, 1, { creationTime: 2 }), process(9, 2)];
    expect(shares()).toEqual([25, 50]);
  });

  it('does not average over a time that nobody watched', () => {
    const { clock, state, shares } = setup();
    state.rows = [process(7, 3)];
    shares();
    clock.advance(600_000);
    expect(shares()).toEqual([null]);
  });

  it('says that the system reports no processor time', () => {
    const { clock, state, shares } = setup();
    state.rows = [process(7, undefined)];
    shares();
    clock.advance(1_000);
    expect(shares()).toEqual([null]);
  });
});
