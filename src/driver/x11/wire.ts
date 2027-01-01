import { Buffer } from 'node:buffer';
import { COOKIE } from './authority';

/** The few requests of the X11 protocol that typing needs, least significant byte first. */

const pad = (length: number) => (4 - (length % 4)) % 4;

export function setupRequest(cookie: Buffer | null): Buffer {
  const name = Buffer.from(cookie ? COOKIE : '', 'latin1');
  const data = cookie ?? Buffer.alloc(0);
  const head = Buffer.alloc(12);
  head.write('l', 0, 'latin1');
  head.writeUInt16LE(11, 2);
  head.writeUInt16LE(name.length, 6);
  head.writeUInt16LE(data.length, 8);
  const gap = (part: Buffer) => Buffer.alloc(pad(part.length));
  return Buffer.concat([head, name, gap(name), data, gap(data)]);
}

export interface Setup {
  minKeycode: number;
  maxKeycode: number;
  root: number;
}

/** The answer to `setupRequest` without its first 8 bytes. */
export function readSetup(body: Buffer): Setup {
  const vendor = body.readUInt16LE(16);
  const formats = body.readUInt8(21);
  return {
    minKeycode: body.readUInt8(26),
    maxKeycode: body.readUInt8(27),
    root: body.readUInt32LE(32 + vendor + pad(vendor) + formats * 8),
  };
}

function request(opcode: number, second: number, words: number): Buffer {
  const bytes = Buffer.alloc(words * 4);
  bytes.writeUInt8(opcode, 0);
  bytes.writeUInt8(second, 1);
  bytes.writeUInt16LE(words, 2);
  return bytes;
}

export function queryExtension(name: string): Buffer {
  const bytes = request(98, 0, 2 + Math.ceil(name.length / 4));
  bytes.writeUInt16LE(name.length, 4);
  bytes.write(name, 8, 'latin1');
  return bytes;
}

export function getKeyboardMapping(first: number, count: number): Buffer {
  const bytes = request(101, 0, 2);
  bytes.writeUInt8(first, 4);
  bytes.writeUInt8(count, 5);
  return bytes;
}

export function changeKeyboardMapping(keycode: number, symbols: readonly number[]): Buffer {
  const bytes = request(100, 1, 2 + symbols.length);
  bytes.writeUInt8(keycode, 4);
  bytes.writeUInt8(symbols.length, 5);
  symbols.forEach((symbol, i) => bytes.writeUInt32LE(symbol, 8 + i * 4));
  return bytes;
}

export function queryPointer(root: number): Buffer {
  const bytes = request(38, 0, 2);
  bytes.writeUInt32LE(root, 4);
  return bytes;
}

/** It answers after every request before it was done. */
export const getInputFocus = (): Buffer => request(43, 0, 1);

export function fakeKey(extension: number, keycode: number, down: boolean): Buffer {
  const bytes = request(extension, 2, 9);
  bytes.writeUInt8(down ? 2 : 3, 4);
  bytes.writeUInt8(keycode, 5);
  return bytes;
}
