/**
 * The chords that leave the program in front of the person (L23 §5.6). Each asks every time.
 */

const ALIASES: Readonly<Record<string, string>> = {
  control: 'ctrl',
  command: 'cmd',
  meta: 'cmd',
  super: 'cmd',
  super_l: 'cmd',
  super_r: 'cmd',
  win: 'cmd',
  windows: 'cmd',
  option: 'alt',
  opt: 'alt',
  altgr: 'alt',
  right_alt: 'alt',
  escape: 'esc',
  del: 'delete',
  return: 'enter',
  kp_enter: 'enter',
  arrowup: 'up',
  arrowdown: 'down',
  arrowleft: 'left',
  arrowright: 'right',
  page_up: 'pageup',
  prior: 'pageup',
  page_down: 'pagedown',
  next: 'pagedown',
  print: 'printscreen',
  ' ': 'space',
};

/** One name for each key, and the modifiers in one order. */
export function chordName(keys: readonly string[]): string {
  const names = keys.map((key) => {
    const lower = key === ' ' ? key : key.trim().toLowerCase();
    return Object.hasOwn(ALIASES, lower) ? (ALIASES[lower] ?? lower) : lower;
  });
  return [...new Set(names)].sort().join('+');
}

const read = (...chords: string[]) => chords.map((chord) => chord.split('+'));

/** `held` counts also with more modifiers: they turn it round or copy, and it still leaves. */
interface Chords {
  held: readonly string[][];
  exact: ReadonlySet<string>;
}
const chords = (held: string[][], exact: string[][] = []): Chords => ({
  held,
  exact: new Set(exact.map((chord) => chordName(chord))),
});

const MAC = chords(
  read(
    // Quits, locks and signs out. The next ones change the program, search and force to quit.
    ...['cmd+q', 'cmd+tab', 'cmd+space', 'cmd+esc'],
    // Pictures and films of the screen.
    ...['cmd+shift+3', 'cmd+shift+4', 'cmd+shift+5', 'cmd+shift+6'],
    // VoiceOver and the accessibility panel.
    'cmd+f5',
  ),
  read(
    'cmd+h',
    // Mission Control, the windows of the program, the spaces and the desktop.
    ...['ctrl+up', 'ctrl+down', 'ctrl+left', 'ctrl+right', 'f11'],
    // The Dock, the next window of any program and the status menus.
    ...['cmd+alt+d', 'ctrl+f3', 'ctrl+f4', 'ctrl+f8'],
  ),
);

/** What Windows and the desktops of Linux have in common. */
const PC = read(
  // Another program, the menu of the system and, with `shift` on Windows, the task manager.
  ...['alt+tab', 'alt+esc', 'ctrl+esc'],
  // The end of the program, its window menu or a search, and a picture of the screen.
  ...['alt+f4', 'alt+space', 'ctrl+alt+delete', 'printscreen'],
);
const WINDOWS = chords(PC);

/** The defaults of GNOME, KDE Plasma and Xfce. Nobody knows here which one runs. */
const LINUX = chords(
  [
    ...PC,
    // A menu, a command, a program and the end of the window in front.
    ...read('alt+f1', 'alt+f2', 'alt+f3', 'alt+f9'),
    // A terminal, the desktop, the lock and the end of the graphic session.
    ...read('ctrl+alt+t', 'ctrl+alt+d', 'ctrl+alt+l', 'ctrl+alt+backspace'),
    ...read('ctrl+alt+up', 'ctrl+alt+down', 'ctrl+alt+left', 'ctrl+alt+right'),
    // Other desktops, other terminals and, with `shift`, the end of the computer's work.
    ...read('ctrl+alt+pageup', 'ctrl+alt+pagedown'),
    ...Array.from({ length: 12 }, (_, i) => ['ctrl', `f${String(i + 1)}`]),
  ],
  read('ctrl+alt+shift+r'),
);

/** The Windows key, or Super, opens the menu of the system alone and with every other key. */
export function isSystemChord(platform: NodeJS.Platform, keys: readonly string[]): boolean {
  const name = chordName(keys);
  const pressed = new Set(name.split('+'));
  if (platform !== 'darwin' && pressed.has('cmd')) return true;
  const { held, exact } = platform === 'darwin' ? MAC : platform === 'win32' ? WINDOWS : LINUX;
  return exact.has(name) || held.some((chord) => chord.every((key) => pressed.has(key)));
}

/** `cmd+shift+4` or `ctrl++`. The last one is the key. */
export function splitChord(text: string): string[] {
  const keys = text.trim() === '' ? [text] : text.trim().split('+');
  // A plus that is itself the key leaves two empty parts.
  if (keys.length > 1 && keys.at(-1) === '' && keys.at(-2) === '') keys.splice(-2, 2, '+');
  return keys.map((key) => (key.length > 1 ? key.trim() : key));
}
