import type { Buffer } from 'node:buffer';

const LOCAL = 256;
const WILD = 65_535;
export const COOKIE = 'MIT-MAGIC-COOKIE-1';

export interface DisplayAddress {
  /** Null: the socket of this computer. */
  host: string | null;
  number: number;
}

/** `:0`, `unix:0.0` or `host:10.0`. */
export function displayAddress(display: string): DisplayAddress | null {
  const match = /^([A-Za-z0-9.-]*):(\d{1,5})(?:\.\d{1,3})?$/.exec(display);
  if (!match) return null;
  const host = match[1] ?? '';
  return { host: host === '' || host === 'unix' ? null : host, number: Number(match[2]) };
}

/** The cookie for a display from an Xauthority file, or null when it names none. */
export function cookieFor(file: Buffer, display: number, hostname: string): Buffer | null {
  let at = 0;
  let fallback: Buffer | null = null;
  const field = (): Buffer | null => {
    if (at + 2 > file.length) return null;
    const end = at + 2 + file.readUInt16BE(at);
    if (end > file.length) return null;
    const value = file.subarray(at + 2, end);
    at = end;
    return value;
  };
  while (at + 2 <= file.length) {
    const family = file.readUInt16BE(at);
    at += 2;
    const [address, number, name, data] = [field(), field(), field(), field()];
    if (!address || !number || !name || !data) return fallback;
    const shown = number.toString('latin1');
    if (name.toString('latin1') !== COOKIE || (shown !== '' && shown !== String(display))) continue;
    if (family === WILD || (family === LOCAL && address.toString() === hostname)) return data;
    fallback ??= data;
  }
  return fallback;
}
