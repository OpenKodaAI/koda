import { chordName, splitChord } from '../chords';

const NAMES: Readonly<Record<string, string>> = {
  ctrl: 'Control',
  cmd: 'Meta',
  alt: 'Alt',
  shift: 'Shift',
  enter: 'Enter',
  esc: 'Escape',
  tab: 'Tab',
  space: 'Space',
  delete: 'Delete',
  backspace: 'Backspace',
  insert: 'Insert',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  page_up: 'PageUp',
  pagedown: 'PageDown',
  page_down: 'PageDown',
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
  arrowup: 'ArrowUp',
  arrowdown: 'ArrowDown',
  arrowleft: 'ArrowLeft',
  arrowright: 'ArrowRight',
  controlormeta: 'ControlOrMeta',
};
const MODIFIERS = new Set(['Control', 'Meta', 'Alt', 'Shift', 'ControlOrMeta']);

export interface PageChord {
  /** As the browser library names it. */
  press: string;
  key: string;
  modifiers: string[];
}

/** One chord, such as `Control+A` or `Enter`. Null for more than one key and for an unknown one. */
export function pageChord(text: string): PageChord | null {
  const parts = splitChord(text).map((key) => {
    const name = chordName([key]);
    if (Object.hasOwn(NAMES, name)) return NAMES[name] ?? null;
    if (/^f(?:[1-9]|1[0-2])$/.test(name)) return name.toUpperCase();
    return [...key].length === 1 ? key : null;
  });
  const key = parts.pop();
  if (key === undefined || key === null) return null;
  const modifiers = parts.filter((part) => part !== null);
  if (modifiers.length !== parts.length || modifiers.some((part) => !MODIFIERS.has(part)))
    return null;
  return { press: [...modifiers, key].join('+'), key, modifiers };
}

const isMain = (part: string) => part !== 'Shift' && part !== 'Alt';

/** Copy and cut (L23 §5.9). Another modifier with them changes nothing in some programs. */
export function copies({ key, modifiers }: PageChord): boolean {
  if (modifiers.some(isMain) && (/^[cx]$/i.test(key) || key === 'Insert')) return true;
  return key === 'Delete' && modifiers.includes('Shift');
}

/** Copy, cut and paste: every chord that reaches the clipboard, which can be the one of the person. */
export function usesClipboard(chord: PageChord): boolean {
  const { key, modifiers } = chord;
  if (copies(chord) || (modifiers.some(isMain) && /^v$/i.test(key))) return true;
  return key === 'Insert' && modifiers.includes('Shift');
}

/** The browser sends the character of the key as an event of its own. */
export const writes = ({ key, modifiers }: PageChord): boolean =>
  (/^(?:Enter|Space)$/.test(key) || [...key].length === 1) &&
  modifiers.every((part) => part === 'Shift');

/** Moves in the page and changes nothing. */
export const moves = ({ key, modifiers }: PageChord): boolean =>
  modifiers.every((part) => part === 'Shift') &&
  /^(?:Tab|Escape|Home|End|PageUp|PageDown|Arrow(?:Up|Down|Left|Right))$/.test(key);
