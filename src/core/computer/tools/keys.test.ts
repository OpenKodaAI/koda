import { expect, it } from 'vitest';
import { copies, pageChord, usesClipboard } from './keys';

const chord = (text: string) => {
  const found = pageChord(text);
  if (!found) throw new Error(text);
  return found;
};

it('L23 §5.9: knows each chord that copies, cuts or pastes, with any other modifier', () => {
  const copy = ['Control+C', 'cmd+c', 'Control+Shift+C', 'Alt+Control+x', 'ControlOrMeta+X'];
  copy.push('Control+Insert', 'Meta+Insert', 'Shift+Delete', 'Control+Shift+Delete');
  const paste = ['Control+V', 'Meta+v', 'Control+Shift+V', 'Meta+Alt+Shift+V', 'ControlOrMeta+V'];
  paste.push('Shift+Insert', 'Alt+Shift+Insert');
  for (const keys of copy) expect([keys, copies(chord(keys))]).toEqual([keys, true]);
  for (const keys of paste) expect([keys, copies(chord(keys))]).toEqual([keys, false]);
  for (const keys of [...copy, ...paste])
    expect([keys, usesClipboard(chord(keys))]).toEqual([keys, true]);
});

it('leaves every other key alone', () => {
  for (const keys of ['c', 'V', 'Shift+C', 'Alt+V', 'Delete', 'Insert', 'Control+A', 'Control+Z'])
    expect([keys, usesClipboard(chord(keys))]).toEqual([keys, false]);
  // The browser knows the letter by its key only, so another spelling is no key at all.
  for (const keys of ['Control+KeyC', 'Control+copy', 'Control+Paste', 'Control+C+V', 'Copy'])
    expect([keys, pageChord(keys)]).toEqual([keys, null]);
});
