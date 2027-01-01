import type { TakeoverInput } from '@/services';

/** Events of a window as input of the page (L23 §5.8). Pure: nothing here keeps what it gets. */

type Modifier = 'alt' | 'control' | 'meta' | 'shift';

interface Held {
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

export const modifiersOf = (event: Held): Modifier[] => [
  ...(event.altKey ? (['alt'] as const) : []),
  ...(event.ctrlKey ? (['control'] as const) : []),
  ...(event.metaKey ? (['meta'] as const) : []),
  ...(event.shiftKey ? (['shift'] as const) : []),
];

interface Placed extends Held {
  clientX: number;
  clientY: number;
}

export interface Area {
  left: number;
  top: number;
  width: number;
  height: number;
}

const clamp = (value: number, max: number) => Math.min(Math.max(value, 0), max);

/** The point of the picture under the pointer. */
export function pointOf(
  event: Pick<Placed, 'clientX' | 'clientY'>,
  area: Area,
  size: { widthPx: number; heightPx: number },
): { x: number; y: number } {
  if (area.width <= 0 || area.height <= 0) return { x: 0, y: 0 };
  return {
    x: clamp(((event.clientX - area.left) * size.widthPx) / area.width, size.widthPx),
    y: clamp(((event.clientY - area.top) * size.heightPx) / area.height, size.heightPx),
  };
}

const BUTTONS = ['left', 'middle', 'right'] as const;
export type PointerButton = (typeof BUTTONS)[number];
export const buttonOf = (button: number): PointerButton | undefined => BUTTONS[button];

/** Pixels of a wheel that counts in lines or in pages. */
const UNIT = [1, 16, 400] as const;
const delta = (value: number, mode: number) =>
  Math.min(Math.max(value * (UNIT[mode as 0 | 1 | 2] ?? 1), -10_000), 10_000);

export const wheelInput = (
  event: Held & { deltaX: number; deltaY: number; deltaMode: number },
  point: { x: number; y: number },
): TakeoverInput => ({
  kind: 'wheel',
  ...point,
  deltaX: delta(event.deltaX, event.deltaMode),
  deltaY: delta(event.deltaY, event.deltaMode),
  modifiers: modifiersOf(event),
});

export interface KeyPress extends Held {
  type: string;
  key: string;
  code: string;
  isComposing?: boolean;
  getModifierState?: (key: string) => boolean;
}

/** Shift and Escape give the keyboard back to Koda. Escape alone belongs to the page. */
export const isReleaseChord = (event: Pick<KeyPress, 'key' | 'shiftKey'>) =>
  event.shiftKey && event.key === 'Escape';

/** Keys of an input method, which arrive as text when the person finished the word. */
const COMPOSING = new Set(['Process', 'Dead', 'Unidentified', 'Compose']);

const character = (key: string) => [...key].length === 1;

/**
 * One key as input, or undefined for a key that the page does not get as a key: a part of a word
 * that an input method writes, and the chord that pastes, whose text comes with the paste.
 */
export function keyInput(event: KeyPress): TakeoverInput | undefined {
  const { key, code, type } = event;
  if (event.isComposing || COMPOSING.has(key) || key.length > 32) return undefined;
  if ((event.ctrlKey || event.metaKey) && key.toLowerCase() === 'v') return undefined;
  const down = type === 'keydown';
  // AltGr, and Option on a Mac, write a character. The page would read them as a shortcut.
  const writes =
    event.getModifierState?.('AltGraph') === true ||
    (event.altKey && !event.ctrlKey && !event.metaKey && !/^[\x20-\x7e]$/.test(key));
  if (character(key) && writes) return down ? { kind: 'text', text: key } : undefined;
  return {
    kind: 'key',
    type: down ? 'down' : 'up',
    key,
    code: code.slice(0, 32),
    ...(down && character(key) ? { text: key } : {}),
    modifiers: modifiersOf(event),
  };
}

const TEXT_LIMIT = 2_000;
/** Pasted or composed text, in the pieces that one input can hold. */
export function textInputs(text: string): TakeoverInput[] {
  const pieces: TakeoverInput[] = [];
  let piece = '';
  for (const char of text) {
    if (piece.length + char.length > TEXT_LIMIT) {
      pieces.push({ kind: 'text', text: piece });
      piece = '';
    }
    piece += char;
  }
  return piece ? [...pieces, { kind: 'text', text: piece }] : pieces;
}
