import { Buffer } from 'node:buffer';
import { DriverRefusal } from '../device';
import type { XConnection } from './connection';
import { readKeyboard } from './keyboard';
import { capitalOf, spareSymbols, symbolOf, type Keymap } from './keymap';
import {
  changeKeyboardMapping,
  fakeKey,
  getInputFocus,
  queryExtension,
  queryPointer,
} from './wire';

const SHIFT_L = 0xffe1;
const LOCK_MASK = 0x02;
/** The bits of the chosen layout. */
const GROUP_MASK = 0x6000;
/**
 * A program reads the new keyboard some time after the change, so a key pressed at once still has
 * its old character there. Measured with Chromium (docs/research/spikes/desktop-driver-x11.md).
 */
const SETTLE_MS = 100;
/** A keyboard has some 40 free keys. A few are enough and leave the rest to others. */
const MAX_BORROWED = 16;

export interface Typist {
  /** What comes next, so that the free keys change once and not for each character. */
  expect(text: string): void;
  /** Presses nothing when `stopped` is true after the answers and the waits of this character. */
  type(character: string, stopped?: () => boolean): Promise<void>;
  close(): void;
}

/**
 * Types on X11 (R4541). `robotjs` cuts a character to a byte, so `ã` presses nothing. This presses
 * the key that has the character, or gives the character to a free key first.
 */
export function createTypist(
  connection: XConnection,
  options: { wait(ms: number): Promise<void> },
): Typist {
  const { root } = connection.setup;
  let extension: number | undefined;
  let keymap: Keymap | undefined;
  /** What was given to a key (`given`) to that key, the one used last at the end. */
  const borrowed = new Map<string, number>();
  let ahead: number[] = [];
  let locked = false;

  async function load(): Promise<Keymap> {
    if (extension === undefined) {
      const reply = await connection.ask(queryExtension('XTEST'));
      if (reply.readUInt8(8) !== 1) throw new DriverRefusal('computer.unsupported');
      extension = reply.readUInt8(9);
    }
    if (keymap && !connection.keyboardChanged()) return keymap;
    keymap = await readKeyboard(connection);
    return keymap;
  }

  const symbolsFor = (symbol: number) =>
    spareSymbols(symbol, (locked ? capitalOf(symbol) : undefined) ?? symbol);
  const given = (symbol: number) => symbolsFor(symbol).join();

  /** Gives free keys to this character and to the ones that come after it, all at once. */
  async function borrow(symbol: number, map: Keymap): Promise<number> {
    const known = borrowed.get(given(symbol));
    if (known !== undefined) {
      borrowed.delete(given(symbol));
      borrowed.set(given(symbol), known);
      return known;
    }
    const wanted = [...new Set([symbol, ...ahead.filter((next) => !map.find(next))])]
      .filter((next) => !borrowed.has(given(next)))
      .slice(0, MAX_BORROWED);
    const taken = new Set(borrowed.values());
    const free = map.spare
      .filter((key) => !taken.has(key))
      .slice(0, Math.max(0, MAX_BORROWED - borrowed.size));
    // The last character on a key is read before the key gets another one.
    if (free.length < wanted.length && borrowed.size > 0) await options.wait(SETTLE_MS);
    for (const next of wanted) {
      let keycode = free.shift();
      if (keycode === undefined) {
        const [oldest] = borrowed;
        // A key of this round is not free again before it was pressed.
        if (!oldest || wanted.map(given).includes(oldest[0])) break;
        borrowed.delete(oldest[0]);
        keycode = oldest[1];
      }
      borrowed.set(given(next), keycode);
      connection.send(changeKeyboardMapping(keycode, symbolsFor(next)));
    }
    const keycode = borrowed.get(given(symbol));
    if (keycode === undefined) throw new DriverRefusal('computer.unsupported');
    await connection.ask(getInputFocus());
    await options.wait(SETTLE_MS);
    return keycode;
  }

  return {
    expect(text) {
      ahead = [...text].map(symbolOf);
    },
    async type(character, stopped = () => false) {
      ahead.shift();
      const map = await load();
      const state = (await connection.ask(queryPointer(root))).readUInt16LE(24);
      locked = (state & LOCK_MASK) !== 0;
      const symbol = symbolOf(character);
      const own = (state & GROUP_MASK) === 0 ? map.find(symbol) : undefined;
      const letter = character.toLowerCase() !== character.toUpperCase();
      const keycode = own?.keycode ?? (await borrow(symbol, map));
      const shifted = own
        ? own.shift !== (locked && letter)
        : locked && capitalOf(symbol) !== undefined;
      const shift = shifted ? map.find(SHIFT_L)?.keycode : undefined;
      if (extension === undefined || stopped()) return;
      const keys = [
        ...(shift === undefined ? [] : [fakeKey(extension, shift, true)]),
        fakeKey(extension, keycode, true),
        fakeKey(extension, keycode, false),
        ...(shift === undefined ? [] : [fakeKey(extension, shift, false)]),
      ];
      connection.send(Buffer.concat(keys));
      await connection.ask(getInputFocus());
    },
    close() {
      // Programs that still read an event would lose its character, so the keys stay as they are.
      connection.close();
    },
  };
}
