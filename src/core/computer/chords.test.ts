import { expect, it } from 'vitest';
import { isSystemChord, splitChord } from './chords';
import { copies, moves, pageChord } from './tools/keys';

it.each([
  ['darwin', 'cmd+q', 'cmd+w'],
  ['darwin', 'Command + Space', 'cmd+s'],
  ['darwin', 'cmd+shift+4', 'cmd+shift+7'],
  ['darwin', 'q+meta', 'alt+f4'],
  ['win32', 'alt+f4', 'ctrl+f4'],
  ['win32', 'win', 'esc'],
  ['win32', 'super+r', 'ctrl+r'],
  ['win32', 'ctrl+shift+esc', 'shift+esc'],
  ['linux', 'ctrl+alt+t', 'ctrl+t'],
  ['linux', 'Control+Alt+F2', 'f2'],
  ['linux', 'super_l', 'shift'],
] as const)(
  'L23 AC 40: on %s "%s" is a chord of the system and "%s" is not',
  (platform, yes, no) => {
    expect(isSystemChord(platform, splitChord(yes))).toBe(true);
    expect(isSystemChord(platform, splitChord(no))).toBe(false);
  },
);

it.each([
  // The Windows key under its other name, the task manager, and the ways to another program.
  ['win32', 'ctrl+esc', 'ctrl+shift+esc', 'alt+esc', 'ctrl+alt+tab', 'ctrl+alt+shift+tab'],
  ['win32', 'alt+space', 'alt+shift+f4', 'PrintScreen', 'alt+print'],
  ['linux', 'alt+f1', 'alt+f2', 'alt+f3', 'alt+f9', 'alt+space', 'alt+esc', 'ctrl+alt+tab'],
  ['linux', 'ctrl+esc', 'ctrl+alt+esc', 'ctrl+alt+l', 'ctrl+alt+d', 'ctrl+alt+backspace'],
  ['linux', 'ctrl+alt+Left', 'ctrl+alt+ArrowUp', 'ctrl+alt+shift+Page_Down', 'ctrl+f2'],
  ['linux', 'Print', 'shift+print', 'ctrl+alt+shift+r', 'ctrl+alt+shift+delete'],
  ['darwin', 'cmd+option+space', 'cmd+shift+q', 'ctrl+cmd+shift+4', 'cmd+shift+6', 'cmd+h'],
  ['darwin', 'ctrl+Up', 'ctrl+ArrowLeft', 'f11', 'cmd+option+d', 'ctrl+f3', 'ctrl+f4', 'ctrl+f8'],
  ['darwin', 'cmd+f5', 'cmd+option+f5'],
])('L23 §5.6: on %s %s and the others leave the program in front', (platform, ...chords) => {
  for (const chord of chords)
    expect(isSystemChord(platform as NodeJS.Platform, splitChord(chord)), chord).toBe(true);
});

it.each([
  ['win32', 'esc', 'shift+esc', 'tab', 'ctrl+tab', 'ctrl+f4', 'f4', 'space', 'ctrl+shift+s'],
  ['linux', 'esc', 'ctrl+tab', 'space', 'f5', 'alt+f', 'ctrl+alt+s', 'ctrl+left', 'ctrl+l'],
  ['darwin', 'esc', 'ctrl+shift+left', 'cmd+shift+h', 'cmd+left', 'cmd+z', 'cmd+3', 'alt+tab'],
])('L23 §5.6: on %s %s and the others stay in it', (platform, ...chords) => {
  for (const chord of chords)
    expect(isSystemChord(platform as NodeJS.Platform, splitChord(chord)), chord).toBe(false);
});

it('splits a chord whose key is a plus or a space', () => {
  expect(splitChord('ctrl++')).toEqual(['ctrl', '+']);
  expect(splitChord('+')).toEqual(['+']);
  expect(splitChord(' ')).toEqual([' ']);
});

it('reads one chord of a page and refuses more than one', () => {
  expect(pageChord('ctrl+a')?.press).toBe('Control+a');
  expect(pageChord('Return')?.press).toBe('Enter');
  expect(pageChord('f5')?.press).toBe('F5');
  expect(pageChord('a+b')).toBeNull();
  expect(pageChord('hello')).toBeNull();
});

it('L23 AC 8: knows each way to copy with the keyboard', () => {
  const copy = (keys: string) => {
    const chord = pageChord(keys);
    return chord !== null && copies(chord);
  };
  for (const keys of [
    'ctrl+c',
    'Meta+C',
    'ControlOrMeta+x',
    'ctrl+shift+c',
    'ctrl+insert',
    'shift+delete',
  ])
    expect(copy(keys), keys).toBe(true);
  for (const keys of ['c', 'ctrl+v', 'Delete', 'shift+insert', 'shift+c'])
    expect(copy(keys), keys).toBe(false);
});

it('L23 §5.5: only keys that move are free of an escalation', () => {
  const free = (keys: string) => {
    const chord = pageChord(keys);
    return chord !== null && moves(chord);
  };
  expect(['Tab', 'shift+Tab', 'Down', 'PageDown'].every(free)).toBe(true);
  expect(['Enter', 'Space', 'ctrl+Tab', 'x', 'Delete'].some(free)).toBe(false);
});
