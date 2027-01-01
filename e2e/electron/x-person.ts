import { readKeymap } from '../../src/driver/x11/keymap';
import { openLocalDisplay } from '../../src/driver/x11/open';
import {
  fakeKey,
  getInputFocus,
  getKeyboardMapping,
  queryExtension,
  queryPointer,
} from '../../src/driver/x11/wire';

const SHIFT = 0xffe1;
const CONTROL = 0xffe3;
const ALT = 0xffe9;
/** Kinds of XTEST events. */
const PRESS = 4;
const RELEASE = 5;
const MOTION = 6;

/** A person at the X server of the test, outside every process of Koda. */
export async function xPerson() {
  const display = await openLocalDisplay(process.env);
  const { minKeycode, maxKeycode, root } = display.setup;
  const count = maxKeycode - minKeycode + 1;
  const mapping = await display.ask(getKeyboardMapping(minKeycode, count));
  const perKey = mapping.readUInt8(1);
  const symbols = Array.from({ length: count * perKey }, (_, i) =>
    mapping.readUInt32LE(32 + i * 4),
  );
  const map = readKeymap(minKeycode, perKey, symbols);
  const xtest = (await display.ask(queryExtension('XTEST'))).readUInt8(9);
  const code = (symbol: number) => {
    const at = symbols.indexOf(symbol);
    if (at < 0) throw new Error('The keyboard of the test lacks a key');
    return minKeycode + Math.floor(at / perKey);
  };

  return {
    /** Where the pointer is, and which button and modifiers are down. */
    async look() {
      const reply = await display.ask(queryPointer(root));
      const state = reply.readUInt16LE(24);
      return {
        x: reply.readInt16LE(16),
        y: reply.readInt16LE(18),
        shift: (state & 0x1) !== 0,
        left: (state & 0x100) !== 0,
      };
    },
    /** The window that gets the keys. */
    async focus() {
      return (await display.ask(getInputFocus())).readUInt32LE(8);
    },
    /** Moves the pointer there and presses the left button. */
    async click(x: number, y: number) {
      const send = (type: number, detail: number) => {
        const bytes = Buffer.alloc(36);
        bytes.writeUInt8(xtest, 0);
        bytes.writeUInt8(2, 1);
        bytes.writeUInt16LE(9, 2);
        bytes.writeUInt8(type, 4);
        bytes.writeUInt8(detail, 5);
        bytes.writeUInt32LE(type === MOTION ? root : 0, 12);
        bytes.writeInt16LE(Math.round(x), 24);
        bytes.writeInt16LE(Math.round(y), 26);
        display.send(bytes);
      };
      send(MOTION, 0);
      send(PRESS, 1);
      send(RELEASE, 1);
      await display.ask(queryPointer(root));
    },
    /** Presses Ctrl, Alt and Shift with a letter, and lets them go. */
    async chord(letter: string) {
      const key = map.find(letter.toLowerCase().charCodeAt(0))?.keycode;
      if (key === undefined) throw new Error('The keyboard of the test lacks a letter');
      const keys = [code(CONTROL), code(ALT), code(SHIFT), key];
      for (const each of keys) display.send(fakeKey(xtest, each, true));
      for (const each of keys.reverse()) display.send(fakeKey(xtest, each, false));
      await display.ask(queryPointer(root));
    },
    close: () => display.close(),
  };
}
export type XPerson = Awaited<ReturnType<typeof xPerson>>;
