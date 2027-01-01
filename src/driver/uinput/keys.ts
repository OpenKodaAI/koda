import { DriverRefusal } from '../device';
import { symbolOf, type Keymap } from '../x11/keymap';

/** Keys by their name in `chord.ts` (linux/input-event-codes.h). They are the same in every layout. */
const NAMED: Readonly<Record<string, number>> = {
  escape: 1,
  backspace: 14,
  tab: 15,
  enter: 28,
  control: 29,
  shift: 42,
  alt: 56,
  space: 57,
  capslock: 58,
  printscreen: 99,
  right_alt: 100,
  home: 102,
  up: 103,
  pageup: 104,
  left: 105,
  right: 106,
  end: 107,
  down: 108,
  pagedown: 109,
  insert: 110,
  delete: 111,
  command: 125,
  menu: 127,
};
const FUNCTION_KEYS = [59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 87, 88].concat(
  Array.from({ length: 12 }, (_, i) => 183 + i),
);
/** X11 counts the same keys from 8. */
const X_OFFSET = 8;
/** The keys of a keyboard, without a power or a sleep key. */
const LAST_KEY = 127;
const POWER = 116;

export const SHIFT = 42;
export const DEVICE_KEYS: readonly number[] = [
  ...Array.from({ length: LAST_KEY }, (_, i) => i + 1).filter((key) => key !== POWER),
  ...FUNCTION_KEYS.slice(12),
];

export interface Key {
  code: number;
  shift: boolean;
}

/**
 * The key of a name or of a character. A character has a key only in the layout of the person, so
 * without one it is refused: the wrong character would be typed and nobody would know.
 */
export function keyOf(name: string, layout: Keymap | null): Key {
  const code = Object.hasOwn(NAMED, name) ? NAMED[name] : undefined;
  if (code !== undefined) return { code, shift: false };
  const f = /^f(\d{1,2})$/.exec(name)?.[1];
  const found =
    f === undefined
      ? [...name].length === 1
        ? layout?.find(symbolOf(name))
        : undefined
      : { keycode: (FUNCTION_KEYS[Number(f) - 1] ?? 0) + X_OFFSET, shift: false };
  const key = found && found.keycode - X_OFFSET;
  if (!found || key === undefined || !DEVICE_KEYS.includes(key))
    throw new DriverRefusal('computer.unsupported');
  return { code: key, shift: found.shift };
}
