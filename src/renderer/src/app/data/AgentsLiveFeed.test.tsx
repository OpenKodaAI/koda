import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAgentLiveStore } from '@/shared/agents';
import { applyAgentLiveItems } from './AgentsLiveFeed';

const item = (agentId: string, mood: string, seq = 1) => ({
  seq,
  agentId,
  mood,
  activity: null,
  workingCount: mood === 'idle' ? 0 : 1,
  contextUsage: null,
});

afterEach(() => {
  useAgentLiveStore.getState().reset();
});

describe('AgentsLiveFeed (L30 §5.7, §5.9 row 28)', () => {
  it('writes agents.live items to the live store', () => {
    applyAgentLiveItems([item('agt_01JM0CK0000000000000000001', 'working')]);
    expect(useAgentLiveStore.getState().live['agt_01JM0CK0000000000000000001']).toEqual({
      mood: 'working',
      activity: null,
      workingCount: 1,
      contextUsage: null,
    });
  });

  it('keeps the working count and the context share of the window (adv-m3 #1)', () => {
    applyAgentLiveItems([
      {
        ...item('agt_a', 'working'),
        workingCount: 2,
        contextUsage: {
          limitTokens: 200_000,
          autoCompactAt: 'off',
          bufferTokens: 0,
          categories: [
            { id: 'messages', tokens: 100_000 },
            { id: 'system', tokens: 20_000 },
          ],
        },
      },
    ]);
    expect(useAgentLiveStore.getState().live['agt_a']).toMatchObject({
      workingCount: 2,
      contextUsage: 0.6,
    });
  });

  it('keeps "no snapshot" as unknown, never as 0', () => {
    applyAgentLiveItems([item('agt_a', 'idle')]);
    expect(useAgentLiveStore.getState().live['agt_a']?.contextUsage).toBeNull();
  });

  it('follows every agent, one entry each, and the latest item wins', () => {
    applyAgentLiveItems([item('agt_a', 'speaking'), item('agt_b', 'thinking')]);
    applyAgentLiveItems([item('agt_a', 'idle', 2)]);
    const live = useAgentLiveStore.getState().live;
    expect(live['agt_a']?.mood).toBe('idle');
    expect(live['agt_b']?.mood).toBe('thinking');
  });

  it('skips a malformed item', () => {
    applyAgentLiveItems([{ seq: 1 }, null, 'x']);
    expect(useAgentLiveStore.getState().live).toEqual({});
  });
});

describe('the live store follows the link (adv-m3 #19)', () => {
  const harnessOf = async () => {
    const { createHarness } = await import('@/services/data/test-harness');
    return createHarness({ target: 'web', params: 'live=off' });
  };

  it('is cleared when the link drops, and fills again from a fresh stream', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { render, act } = await import('@testing-library/react');
    const { DataLayerProvider } = await import('@/services');
    const { AgentsLiveFeed } = await import('./AgentsLiveFeed');
    const harness = await harnessOf();
    render(
      <DataLayerProvider layer={harness.layer}>
        <AgentsLiveFeed />
      </DataLayerProvider>,
    );
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(Object.keys(useAgentLiveStore.getState().live).length).toBeGreaterThan(0);
    useAgentLiveStore.getState().setLive('agt_x', { mood: 'working' });

    act(() => harness.layer.connection.setState('reconnecting'));
    expect(useAgentLiveStore.getState().live).toEqual({});
    expect(harness.layer.streams.cursorOf('agents.live', {})).toBeUndefined();

    act(() => harness.layer.connection.setState('ready'));
    harness.layer.streams.reopenAll();
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(Object.keys(useAgentLiveStore.getState().live).length).toBeGreaterThan(0);
    expect(useAgentLiveStore.getState().live['agt_x']).toBeUndefined();
    vi.useRealTimers();
  });
});
