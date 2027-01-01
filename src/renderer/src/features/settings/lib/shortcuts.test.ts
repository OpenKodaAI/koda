import type { Shortcut } from '@/domain';
import { comboId, filterShortcuts, findConflict, keysFromEvent } from './shortcuts';

const list: Shortcut[] = [
  { id: 'search', group: 'general', label: 'Quick search', keys: ['mod', 'K'] },
  { id: 'sidebar', group: 'general', label: 'Toggle sidebar', keys: ['mod', 'B'] },
  { id: 'send', group: 'chat', label: 'Send message', keys: ['enter'] },
  { id: 'unset', group: 'code', label: 'Nothing yet', keys: [] },
];

const key = (
  k: string,
  mods: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey', boolean>> = {},
) => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

describe('findConflict', () => {
  it('finds another shortcut with the same keys, in any order and case', () => {
    expect(findConflict(list, 'sidebar', ['K', 'mod'])?.id).toBe('search');
    expect(findConflict(list, 'sidebar', ['mod', 'k'])?.id).toBe('search');
  });

  it('ignores the shortcut being edited, free combos and empty bindings', () => {
    expect(findConflict(list, 'search', ['mod', 'K'])).toBeUndefined();
    expect(findConflict(list, 'search', ['mod', 'shift', 'K'])).toBeUndefined();
    expect(findConflict(list, 'search', [])).toBeUndefined();
  });
});

describe('keysFromEvent', () => {
  it('maps the platform modifier to mod', () => {
    expect(keysFromEvent(key('k', { metaKey: true }), 'mac')).toEqual(['mod', 'K']);
    expect(keysFromEvent(key('k', { ctrlKey: true }), 'win')).toEqual(['mod', 'K']);
    expect(keysFromEvent(key('k', { ctrlKey: true }), 'mac')).toEqual(['ctrl', 'K']);
  });

  it('names special keys and waits while only modifiers are down', () => {
    expect(keysFromEvent(key('Enter', { shiftKey: true }), 'mac')).toEqual(['shift', 'enter']);
    expect(keysFromEvent(key('ArrowUp', { altKey: true }), 'mac')).toEqual(['alt', 'up']);
    expect(keysFromEvent(key('Shift', { shiftKey: true }), 'mac')).toBeNull();
  });

  it('produces combos comparable with comboId', () => {
    const keys = keysFromEvent(key('K', { metaKey: true, shiftKey: true }), 'mac')!;
    expect(comboId(keys)).toBe(comboId(['shift', 'mod', 'k']));
  });
});

describe('filterShortcuts', () => {
  it('matches labels and key names', () => {
    expect(filterShortcuts(list, 'side', (s) => s.label).map((s) => s.id)).toEqual(['sidebar']);
    expect(filterShortcuts(list, 'enter', (s) => s.label).map((s) => s.id)).toEqual(['send']);
    expect(filterShortcuts(list, '', (s) => s.label)).toHaveLength(4);
  });
});
