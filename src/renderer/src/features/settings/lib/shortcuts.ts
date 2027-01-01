import type { Shortcut } from '@/domain';
import type { Platform } from '@/shared/lib/platform';
import { normalize } from './settings-index';

export interface KeyEventLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

const MODIFIER_KEYS = new Set(['Meta', 'Control', 'Alt', 'Shift', 'OS', 'Hyper', 'Super']);

const NAMED: Record<string, string> = {
  Enter: 'enter',
  Escape: 'esc',
  Backspace: 'backspace',
  Delete: 'delete',
  Tab: 'tab',
  ' ': 'space',
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
};

/**
 * Turns a keydown into mac-notation keys (`['mod', 'shift', 'K']`). The platform's primary
 * modifier becomes `mod`. Returns null while only modifiers are held.
 */
export function keysFromEvent(event: KeyEventLike, platform: Platform): string[] | null {
  if (MODIFIER_KEYS.has(event.key)) return null;
  const mod = platform === 'mac' ? event.metaKey : event.ctrlKey;
  const ctrl = platform === 'mac' && event.ctrlKey;
  const key = NAMED[event.key] ?? (event.key.length === 1 ? event.key.toUpperCase() : event.key);
  return [
    ...(mod ? ['mod'] : []),
    ...(ctrl ? ['ctrl'] : []),
    ...(event.altKey ? ['alt'] : []),
    ...(event.shiftKey ? ['shift'] : []),
    key,
  ];
}

/** Order-insensitive, case-insensitive identity of a key combination. */
export function comboId(keys: string[]): string {
  return keys
    .map((k) => k.toLowerCase())
    .sort()
    .join('+');
}

/** The shortcut (other than `id`) already bound to `keys`, if any. */
export function findConflict(
  shortcuts: Shortcut[],
  id: string,
  keys: string[],
): Shortcut | undefined {
  if (keys.length === 0) return undefined;
  const target = comboId(keys);
  return shortcuts.find((s) => s.id !== id && s.keys.length > 0 && comboId(s.keys) === target);
}

export function filterShortcuts<S extends Shortcut>(
  shortcuts: S[],
  query: string,
  label: (s: Shortcut) => string,
): S[] {
  const q = normalize(query);
  if (!q) return shortcuts;
  return shortcuts.filter(
    (s) => normalize(label(s)).includes(q) || normalize(s.keys.join(' ')).includes(q),
  );
}
