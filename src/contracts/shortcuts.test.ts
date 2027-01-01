import { describe, expect, it } from 'vitest';
import {
  SHORTCUT_CATALOGUE,
  effectiveKeys,
  isReservedShortcut,
  isValidKeyGrammar,
  normalizeKeys,
  shortcutBindingProblem,
  shortcutConflicts,
  shortcutSpec,
  type ShortcutPlatform,
  type ShortcutSpec,
} from './shortcuts';

function spec(id: string): ShortcutSpec {
  const found = shortcutSpec(id);
  if (!found) throw new Error(`no shortcut ${id}`);
  return found;
}

const platforms: ShortcutPlatform[] = ['mac', 'other'];

describe('shortcut catalogue (L26 §5.4)', () => {
  it('keeps every id of the UI-phase catalogue and adds the three global entries', () => {
    const ids = SHORTCUT_CATALOGUE.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ['quick-search', 'send', 'stage-file', 'go-agents', 'open-terminal']) {
      expect(ids).toContain(id);
    }
    expect(spec('stop-computer-use')).toMatchObject({
      scope: 'global',
      defaultKeys: { mac: ['ctrl', 'alt', 'mod', 'K'], other: ['ctrl', 'alt', 'shift', 'S'] },
    });
    expect(spec('kill-switch').defaultKeys.other).toEqual(['ctrl', 'alt', 'shift', 'K']);
    expect(spec('show-koda').defaultKeys).toEqual({ mac: [], other: [] });
    for (const s of SHORTCUT_CATALOGUE) expect(s.labelKey).toBe(`shortcutLabels.${s.id}`);
  });

  it('has defaults that obey its own rules and do not conflict on either platform', () => {
    for (const platform of platforms) {
      for (const s of SHORTCUT_CATALOGUE) {
        expect(shortcutBindingProblem(s, s.defaultKeys[platform], platform), s.id).toBeNull();
        expect(shortcutConflicts(s.id, s.defaultKeys[platform], {}, platform), s.id).toEqual([]);
      }
    }
  });
});

describe('shortcut rules', () => {
  it('accepts modifiers then one key from the grammar', () => {
    expect(isValidKeyGrammar(['mod', 'shift', 'F12'])).toBe(true);
    expect(isValidKeyGrammar([])).toBe(true);
    expect(isValidKeyGrammar(['mod', 'mod', 'K'])).toBe(false);
    expect(isValidKeyGrammar(['K', 'mod'])).toBe(false);
    expect(isValidKeyGrammar(['mod', 'k'])).toBe(false);
    expect(isValidKeyGrammar(['mod', 'F13'])).toBe(false);
  });

  it('treats mod as ctrl outside macOS', () => {
    expect(normalizeKeys(['shift', 'mod', 'K'], 'other')).toBe('ctrl+shift+K');
    expect(normalizeKeys(['shift', 'mod', 'K'], 'mac')).toBe('mod+shift+K');
  });

  it('refuses reserved bindings (AC 12)', () => {
    expect(shortcutBindingProblem(spec('new-chat'), ['mod', 'Q'], 'mac')).toBe('shortcut.reserved');
    expect(shortcutBindingProblem(spec('new-chat'), ['ctrl', 'Q'], 'other')).toBe(
      'shortcut.reserved',
    );
    expect(isReservedShortcut(['mod', 'H'], 'mac')).toBe(true);
    expect(isReservedShortcut(['mod', 'H'], 'other')).toBe(false);
    expect(isReservedShortcut(['alt', 'F4'], 'other')).toBe(true);
    expect(isReservedShortcut(['tab'], 'mac')).toBe(true);
  });

  it('allows bare keys only in chat and composer contexts, and needs two modifiers for global', () => {
    expect(shortcutBindingProblem(spec('stop'), ['up'], 'mac')).toBeNull();
    expect(shortcutBindingProblem(spec('stop'), ['K'], 'mac')).toBe('shortcut.invalid');
    expect(shortcutBindingProblem(spec('new-chat'), ['esc'], 'mac')).toBe('shortcut.invalid');
    expect(shortcutBindingProblem(spec('show-koda'), ['mod', 'J'], 'mac')).toBe('shortcut.invalid');
    expect(shortcutBindingProblem(spec('show-koda'), ['mod', 'alt', 'J'], 'mac')).toBeNull();
  });

  it('reports conflicts between overlapping contexts (AC 12)', () => {
    expect(shortcutConflicts('new-chat', ['mod', 'K'], {}, 'mac')).toEqual(['quick-search']);
    expect(shortcutConflicts('commit', ['enter'], {}, 'mac')).toEqual([]);
    expect(
      shortcutConflicts('stop-computer-use', ['ctrl', 'alt', 'shift', 'K'], {}, 'other'),
    ).toEqual(['kill-switch']);
    expect(shortcutConflicts('new-chat', ['mod', 'K'], { 'quick-search': [] }, 'mac')).toEqual([]);
  });

  it('resolves effective keys from overrides', () => {
    expect(effectiveKeys(spec('new-chat'), { 'new-chat': [] }, 'mac')).toEqual([]);
    expect(effectiveKeys(spec('new-chat'), {}, 'other')).toEqual(['mod', 'N']);
  });
});
