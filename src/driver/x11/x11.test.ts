import { Buffer } from 'node:buffer';
import { describe, expect, it } from 'vitest';
import { cookieFor, displayAddress } from './authority';
import { readKeymap, spareSymbols, symbolOf } from './keymap';
import type { XConnection } from './connection';
import { createTypist } from './typist';

const field = (value: string | Buffer) => {
  const data = Buffer.from(value as string);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(data.length);
  return Buffer.concat([length, data]);
};
const entry = (family: number, address: string, display: string, name: string, data: string) => {
  const head = Buffer.alloc(2);
  head.writeUInt16BE(family);
  return Buffer.concat([head, ...[address, display, name, data].map((part) => field(part))]);
};
const NAME = 'MIT-MAGIC-COOKIE-1';

describe('the address and the cookie of a display', () => {
  it('reads the forms of DISPLAY and refuses a path', () => {
    expect(displayAddress(':1.0')).toEqual({ host: null, number: 1 });
    expect(displayAddress('unix:7')).toEqual({ host: null, number: 7 });
    expect(displayAddress('localhost:10.0')).toEqual({ host: 'localhost', number: 10 });
    for (const bad of ['', '/tmp/x:0', 'a b:0', ':']) expect(displayAddress(bad)).toBeNull();
  });

  it('takes the cookie of this computer and display', () => {
    const file = Buffer.concat([
      entry(256, 'here', '9', NAME, 'other-display'),
      entry(256, 'there', '1', NAME, 'other-host'),
      entry(256, 'here', '1', 'XDM-AUTHORIZATION-1', 'other-kind'),
      entry(256, 'here', '1', NAME, 'mine'),
    ]);
    expect(cookieFor(file, 1, 'here')?.toString()).toBe('mine');
    expect(cookieFor(file, 1, 'renamed')?.toString()).toBe('other-host');
    expect(cookieFor(file.subarray(0, 9), 1, 'here')).toBeNull();
    expect(cookieFor(Buffer.alloc(0), 1, 'here')).toBeNull();
  });
});

const A = [0x61, 0x41, 0x61, 0x41];
const SHIFT = [0xffe1, 0, 0xffe1, 0];
const FREE = [0, 0, 0, 0];

const LOCK = 0x02;
/**
 * What a program reads from a key. Measured with Xvfb and `XLookupString`: the server knows a pair
 * of Latin-1 as one letter, where shift turns the lock around. On another key the program makes a
 * letter of Latin-1 a capital by itself.
 */
function read([low = 0, high = 0]: readonly number[], shifted: boolean, locked: boolean): number {
  const latin = (symbol: number) => (symbol <= 0xff ? String.fromCharCode(symbol) : '');
  const capital = latin(low).toUpperCase();
  if (high !== low && latin(high) === capital) return shifted !== locked ? high : low;
  const symbol = shifted ? high : low;
  const upper = latin(symbol).toUpperCase();
  return locked && upper.length === 1 && upper <= 'ÿ' ? upper.charCodeAt(0) : symbol;
}

/** An X server that knows a keyboard and writes down what was pressed. */
function fakeServer(keys: number[][], first = 0) {
  const now = { state: first };
  const pressed: string[] = [];
  const names = new Map<number, number[]>(keys.map((key, i) => [8 + i, key]));
  let changed = false;
  const shift = 8 + keys.indexOf(SHIFT);
  let shifted = false;
  const take = (bytes: Buffer) => {
    for (let at = 0; at < bytes.length; at += bytes.readUInt16LE(at + 2) * 4) {
      const code = bytes.readUInt8(at);
      if (code === 100) {
        const count = bytes.readUInt8(at + 5);
        const symbols = Array.from({ length: count }, (_, i) => bytes.readUInt32LE(at + 8 + i * 4));
        names.set(bytes.readUInt8(at + 4), symbols);
        changed = true;
      } else if (code === 130) {
        const down = bytes.readUInt8(at + 4) === 2;
        const key = bytes.readUInt8(at + 5);
        if (key === shift) shifted = down;
        else if (down)
          pressed.push(read(names.get(key) ?? [], shifted, (now.state & LOCK) !== 0).toString(16));
      }
    }
  };
  const connection: XConnection = {
    setup: { minKeycode: 8, maxKeycode: 7 + keys.length, root: 1 },
    send: take,
    ask(request) {
      const reply = Buffer.alloc(32);
      const code = request.readUInt8(0);
      if (code === 98) return (reply.writeUInt8(1, 8), reply.writeUInt8(130, 9), done(reply));
      if (code === 38) return (reply.writeUInt16LE(now.state, 24), done(reply));
      if (code !== 101) return done(reply);
      reply.writeUInt8(4, 1);
      const map = Buffer.alloc(names.size * 16);
      [...names.values()].flat().forEach((symbol, i) => map.writeUInt32LE(symbol, i * 4));
      return done(Buffer.concat([reply, map]));
    },
    keyboardChanged() {
      const was = changed;
      changed = false;
      return was;
    },
    close: () => undefined,
  };
  return { connection, pressed, names, now };
}
const done = (reply: Buffer) => Promise.resolve(reply);

describe('typing on X11', () => {
  const type = async (
    server: ReturnType<typeof fakeServer>,
    text: string,
    waits: number[] = [],
  ) => {
    const typist = createTypist(server.connection, { wait: async (ms) => void waits.push(ms) });
    typist.expect(text);
    for (const character of text) await typist.type(character);
  };
  const hex = (text: string) => [...text].map((character) => symbolOf(character).toString(16));

  it('uses the keys of the layout, with shift for the second character', async () => {
    const server = fakeServer([SHIFT, A, FREE]);
    await type(server, 'aA');
    expect(server.pressed).toEqual(['61', '41']);
    expect(server.names.get(10)).toEqual(FREE);
  });

  it('turns the caps lock around for a letter', async () => {
    const server = fakeServer([SHIFT, A, FREE], LOCK);
    await type(server, 'aA');
    expect(server.pressed).toEqual(['61', '41']);
  });

  it('types a letter on a free key as it is while the caps lock is on', async () => {
    const server = fakeServer([SHIFT, A, FREE, FREE, FREE, FREE, FREE, FREE], LOCK);
    await type(server, 'ãÃßŝ!');
    expect(server.pressed).toEqual(hex('ãÃßŝ!'));
  });

  it('types the same letter before and after a change of the caps lock', async () => {
    const server = fakeServer([SHIFT, A, FREE, FREE]);
    const typist = createTypist(server.connection, { wait: async () => undefined });
    for (const state of [0, LOCK, 0, LOCK]) {
      server.now.state = state;
      await typist.type('ã');
    }
    expect(server.pressed).toEqual(hex('ãããã'));
  });

  it('gives a character without a key to a free one', async () => {
    const server = fakeServer([SHIFT, A, FREE, FREE, FREE]);
    await type(server, 'aãç😀ã');
    expect(server.pressed).toEqual(hex('aãç😀ã'));
    expect(symbolOf('ã')).toBe(0xe3);
    expect(symbolOf('😀')).toBe(0x0101_f600);
  });

  it('waits before a free key gets another character', async () => {
    const waits: number[] = [];
    const server = fakeServer([SHIFT, A, FREE, FREE]);
    await type(server, 'ãçéã', waits);
    expect(server.pressed).toEqual(hex('ãçéã'));
    // Two keys for three characters: the first two together, the third and the first again alone.
    expect(waits).toEqual([100, 100, 100, 100, 100]);
  });

  it('uses free keys for everything when another layout is chosen', async () => {
    const server = fakeServer([SHIFT, A, FREE], 0x2000);
    await type(server, 'a');
    expect(server.names.get(10)).toEqual(spareSymbols(0x61));
  });

  it('presses nothing when the stop came while a free key got the character', async () => {
    const server = fakeServer([SHIFT, A, FREE]);
    let stopped = false;
    const typist = createTypist(server.connection, { wait: async () => void (stopped = true) });
    await typist.type('ã', () => stopped);
    expect(server.pressed).toEqual([]);
  });

  it('refuses when no key is free', async () => {
    await expect(type(fakeServer([SHIFT, A]), 'ã')).rejects.toMatchObject({
      code: 'computer.unsupported',
    });
  });

  it('takes back the keys of a driver that was killed, and no key of a person', () => {
    const cedilla = [0xe7, 0xc7, 0xe7, 0xc7];
    const map = readKeymap(8, 4, [spareSymbols(0xe3), cedilla, FREE].flat());
    expect(map.spare).toEqual([10, 8]);
    expect(map.find(0xe7)).toEqual({ keycode: 9, shift: false });
    expect(map.find(0xc7)).toEqual({ keycode: 9, shift: true });
  });
});
