import { describe, expect, it } from 'vitest';
import { faultsFromEnv, InjectedFault, noFaults, recordingFaults } from './faults';

describe('fault points', () => {
  it('does nothing in production', () => {
    expect(() => noFaults.hit('log.afterAppend')).not.toThrow();
  });

  it('parses KODA_FAULTS and ignores unknown points and actions', () => {
    const exits: number[] = [];
    const faults = faultsFromEnv(
      'log.afterAppend:exit, tool.afterStarted:throw, nope:exit, seal.beforeAnchor:boom',
      (c) => exits.push(c),
    );
    faults.hit('log.afterAppend');
    expect(exits).toEqual([137]);
    expect(() => faults.hit('tool.afterStarted')).toThrow(InjectedFault);
    expect(() => faults.hit('seal.beforeAnchor')).not.toThrow();
    expect(faultsFromEnv(undefined, () => undefined)).toBe(noFaults);
  });

  it('names the topics that the feed leaves out', () => {
    const faults = faultsFromEnv('feed.tasks:drop, feed.agents:exit', () => undefined);
    expect(['tasks', 'agents'].map((topic) => faults.drops?.(topic))).toEqual([true, false]);
    expect(faultsFromEnv('feed.agents:exit', () => undefined)).toBe(noFaults);
  });

  it('records hits and throws only at armed points', () => {
    const faults = recordingFaults(['approval.beforeResolve']);
    faults.hit('rowMac.afterStep1');
    expect(() => faults.hit('approval.beforeResolve')).toThrow(/approval.beforeResolve/);
    expect(faults.hits).toEqual(['rowMac.afterStep1', 'approval.beforeResolve']);
  });
});
