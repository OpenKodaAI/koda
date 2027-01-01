import { DriverRefusal } from './device';

/** Other names of a key, as models and people write them, to the names of `robotjs`. */
const ALIASES: Readonly<Record<string, string>> = {
  ctrl: 'control',
  cmd: 'command',
  meta: 'command',
  super: 'command',
  super_l: 'command',
  win: 'command',
  windows: 'command',
  option: 'alt',
  opt: 'alt',
  altgr: 'right_alt',
  return: 'enter',
  kp_enter: 'enter',
  esc: 'escape',
  del: 'delete',
  ins: 'insert',
  arrowup: 'up',
  arrowdown: 'down',
  arrowleft: 'left',
  arrowright: 'right',
  page_up: 'pageup',
  page_down: 'pagedown',
  prior: 'pageup',
  next: 'pagedown',
  caps_lock: 'capslock',
  print: 'printscreen',
  plus: '+',
  minus: '-',
  comma: ',',
  period: '.',
  slash: '/',
};
const MODIFIERS = new Set(['control', 'alt', 'shift', 'command']);
const NAMED = new Set([
  ...['backspace', 'delete', 'enter', 'tab', 'escape', 'up', 'down', 'right', 'left', 'home'],
  ...['end', 'pageup', 'pagedown', 'capslock', 'space', 'printscreen', 'insert', 'menu'],
  ...['command', 'alt', 'right_alt', 'control', 'shift'],
  ...Array.from({ length: 24 }, (_, i) => `f${i + 1}`),
]);

/** The last name is the key, the ones before it are modifiers. An unknown name presses nothing. */
export function readChord(chord: readonly string[]): { key: string; modifiers: string[] } {
  const names = chord.map((name) => {
    const lower = name.toLowerCase();
    return Object.hasOwn(ALIASES, lower) ? (ALIASES[lower] ?? lower) : lower;
  });
  const key = names.at(-1) ?? '';
  const modifiers = names.slice(0, -1);
  // One printable ASCII character has a key. `robotjs` cuts another one to a byte.
  const known = NAMED.has(key) || /^[!-~]$/.test(key);
  if (!known || modifiers.some((name) => !MODIFIERS.has(name)))
    throw new DriverRefusal('computer.unsupported');
  return { key, modifiers };
}
