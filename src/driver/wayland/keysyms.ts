import { DriverRefusal } from '../device';
import { symbolOf } from '../x11/keymap';

/** The symbols (keysymdef.h) of the names of `chord.ts`. */
const NAMED: Readonly<Record<string, number>> = {
  backspace: 0xff08,
  tab: 0xff09,
  enter: 0xff0d,
  escape: 0xff1b,
  home: 0xff50,
  left: 0xff51,
  up: 0xff52,
  right: 0xff53,
  down: 0xff54,
  pageup: 0xff55,
  pagedown: 0xff56,
  end: 0xff57,
  printscreen: 0xff61,
  insert: 0xff63,
  menu: 0xff67,
  capslock: 0xffe5,
  shift: 0xffe1,
  control: 0xffe3,
  alt: 0xffe9,
  right_alt: 0xfe03,
  command: 0xffeb,
  delete: 0xffff,
  space: 0x20,
};
const F1 = 0xffbe;

export function keysymOf(name: string): number {
  const named = Object.hasOwn(NAMED, name) ? NAMED[name] : undefined;
  if (named !== undefined) return named;
  const f = /^f(\d{1,2})$/.exec(name)?.[1];
  if (f !== undefined) return F1 + Number(f) - 1;
  if ([...name].length !== 1) throw new DriverRefusal('computer.unsupported');
  return symbolOf(name);
}

/** The keys behind the characters of a text that have no picture. */
export const typedName = (character: string): string =>
  character === '\n' || character === '\r' ? 'enter' : character === '\t' ? 'tab' : character;
