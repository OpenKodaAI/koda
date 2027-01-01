import { beforeEach, describe, expect, it } from 'vitest';
import {
  resolveAgentLive,
  resolveContextUsage,
  resolveWorkingCount,
  useAgentLiveStore,
} from './live-store';

const agent = { id: 'a1', mood: 'idle' as const, activity: 'Waiting' };

describe('agent live store', () => {
  beforeEach(() => useAgentLiveStore.getState().reset());

  it('falls back to the stored record', () => {
    expect(resolveAgentLive(agent, undefined)).toEqual({ mood: 'idle', activity: 'Waiting' });
  });

  it('overrides mood and keeps, replaces or clears the activity', () => {
    expect(resolveAgentLive(agent, { mood: 'working' }).activity).toBe('Waiting');
    expect(resolveAgentLive(agent, { mood: 'working', activity: 'Reading' }).activity).toBe(
      'Reading',
    );
    expect(resolveAgentLive(agent, { mood: 'speaking', activity: null }).activity).toBeUndefined();
  });

  it('sets and clears one agent without touching others', () => {
    const { setLive, clearLive } = useAgentLiveStore.getState();
    setLive('a1', { mood: 'working' });
    setLive('a2', { mood: 'thinking' });
    clearLive('a1');
    expect(useAgentLiveStore.getState().live).toEqual({ a2: { mood: 'thinking' } });
  });
});

describe('context share and working count of an agent (adv-m3 #1)', () => {
  it('takes the live feed over the stored view, and null as unknown', () => {
    expect(resolveContextUsage(0.2, { mood: 'idle', contextUsage: 0.6 })).toBe(0.6);
    expect(resolveContextUsage(0.2, { mood: 'idle', contextUsage: null })).toBeNull();
    expect(resolveContextUsage(0.2, { mood: 'idle' })).toBe(0.2);
    expect(resolveContextUsage(0.2, undefined)).toBe(0.2);
  });

  it('is unknown, never 0, when nothing has a figure', () => {
    expect(resolveContextUsage(undefined, undefined)).toBeNull();
    expect(resolveContextUsage(null, { mood: 'idle' })).toBeNull();
  });

  it('keeps a real 0 as 0', () => {
    expect(resolveContextUsage(null, { mood: 'idle', contextUsage: 0 })).toBe(0);
  });

  it('counts the working runs from the live feed', () => {
    expect(resolveWorkingCount(0, { mood: 'working', workingCount: 3 })).toBe(3);
    expect(resolveWorkingCount(1, { mood: 'working' })).toBe(1);
    expect(resolveWorkingCount(undefined, undefined)).toBe(0);
  });
});
