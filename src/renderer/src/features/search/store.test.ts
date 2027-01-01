import { describe, expect, it } from 'vitest';
import { useLayout } from '@/shared/layout';
import { directChatHref, openQuickSearch, pushRecent, useSearchStore } from './store';

describe('pushRecent', () => {
  it('moves a path to the front without duplicates', () => {
    expect(pushRecent(['/a', '/b', '/c'], '/b')).toEqual(['/b', '/a', '/c']);
  });

  it('caps the list', () => {
    expect(pushRecent(['/a', '/b', '/c'], '/d', 3)).toEqual(['/d', '/a', '/b']);
  });
});

describe('openQuickSearch', () => {
  it('starts new-chat scoped to agents and restarts the palette', () => {
    const before = useSearchStore.getState().session;
    openQuickSearch('new-chat');
    const state = useSearchStore.getState();
    expect(state.mode).toBe('new-chat');
    expect(state.initialScope).toBe('agents');
    expect(state.session).toBe(before + 1);
    expect(useLayout.getState().searchOpen).toBe(true);
  });

  it('resets to plain navigation', () => {
    openQuickSearch('new-tab');
    useSearchStore.getState().reset();
    expect(useSearchStore.getState()).toMatchObject({ mode: 'navigate', initialScope: null });
  });
});

describe('directChatHref', () => {
  it('maps agent results to their direct conversation', () => {
    expect(directChatHref('agent:rune')).toBe('/chat/dm-rune');
    expect(directChatHref('conversation:launch')).toBeUndefined();
  });
});
