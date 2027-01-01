/**
 * What a program or library is made for, read from its header and never from its name (L29 §5.1).
 * The files of a package come from other people, so a header that makes no sense counts as unknown.
 */
import { closeSync, openSync, readFileSync, readSync } from 'node:fs';

export type Platform = 'darwin' | 'linux' | 'win32';
export type Arch = 'x64' | 'arm64';
export interface Target {
  platform: Platform;
  arch: Arch;
}
export interface Binary {
  platform: Platform;
  /** More than one in a universal file of macOS. `other` is one that Koda has no build for. */
  archs: readonly (Arch | 'x86' | 'other')[];
  /** Only what is linked at run time asks for a C library. */
  libc?: 'glibc' | 'musl';
  /** Windows: a DLL, which only a program of the same processor can load. */
  library?: true;
}

const ELF_MACHINE: Readonly<Record<number, Arch>> = { 62: 'x64', 183: 'arm64' };
const PE_MACHINE: Readonly<Record<number, Arch | 'x86'>> = {
  0x14c: 'x86',
  0x8664: 'x64',
  0xaa64: 'arm64',
};
const MACH_CPU: Readonly<Record<number, Arch>> = { 0x01000007: 'x64', 0x0100000c: 'arm64' };
/** A class file of Java begins with the same four bytes, and its version is 45 or more. */
const MOST_SLICES = 30;

/** Undefined: no program and no library. */
export function binaryOf(data: Buffer): Binary | undefined {
  try {
    if (data.length < 8) return undefined;
    if (data.readUInt32BE(0) === 0x7f454c46) return elf(data);
    if (data.readUInt16BE(0) === 0x4d5a) return pe(data);
    return machO(data);
  } catch (error) {
    if (error instanceof RangeError) return undefined;
    throw error;
  }
}

function pe(data: Buffer): Binary | undefined {
  const at = data.readUInt32LE(0x3c);
  if (data.readUInt32BE(at) !== 0x50450000) return undefined;
  const library = (data.readUInt16LE(at + 22) & 0x2000) !== 0;
  const arch = PE_MACHINE[data.readUInt16LE(at + 4)] ?? 'other';
  return { platform: 'win32', archs: [arch], ...(library ? { library } : {}) };
}

function machO(data: Buffer): Binary | undefined {
  const magic = data.readUInt32BE(0);
  const cpu = (value: number) => MACH_CPU[value] ?? 'other';
  if (magic === 0xcffaedfe || magic === 0xcefaedfe)
    return { platform: 'darwin', archs: [cpu(data.readUInt32LE(4))] };
  if (magic !== 0xcafebabe && magic !== 0xcafebabf) return undefined;
  const count = data.readUInt32BE(4);
  if (count === 0 || count > MOST_SLICES) return undefined;
  const size = magic === 0xcafebabe ? 20 : 32;
  const archs = Array.from({ length: count }, (_, i) => cpu(data.readUInt32BE(8 + i * size)));
  return { platform: 'darwin', archs };
}

function elf(data: Buffer): Binary {
  const wide = data.readUInt8(4) === 2;
  const little = data.readUInt8(5) === 1;
  const machine = little ? data.readUInt16LE(18) : data.readUInt16BE(18);
  const arch = wide && little ? (ELF_MACHINE[machine] ?? 'other') : 'other';
  const libc = arch === 'other' ? undefined : libcOf(data);
  return { platform: 'linux', archs: [arch], ...(libc ? { libc } : {}) };
}

/** The C library by the names of the loader and of the libraries that the file asks for. */
function libcOf(data: Buffer): Binary['libc'] {
  const word = (at: number) => Number(data.readBigUInt64LE(at));
  const text = (at: number) => {
    const end = data.indexOf(0, at);
    return data.toString('latin1', at, end < 0 ? at : end);
  };
  const start = word(32);
  const size = data.readUInt16LE(54);
  const segments = Array.from({ length: data.readUInt16LE(56) }, (_, i) => {
    const at = start + i * size;
    const [offset, address, length] = [word(at + 8), word(at + 16), word(at + 32)];
    return { type: data.readUInt32LE(at), offset, address, length };
  });
  const names: string[] = [];
  const loader = segments.find(({ type }) => type === 3);
  if (loader) names.push(text(loader.offset));
  const dynamic = segments.find(({ type }) => type === 2);
  if (dynamic) {
    const entries: [tag: number, value: number][] = [];
    for (let at = dynamic.offset; at < dynamic.offset + dynamic.length; at += 16)
      entries.push([word(at), word(at + 8)]);
    const address = entries.find(([tag]) => tag === 5)?.[1] ?? 0;
    const holds = segments.find(
      ({ type, address: from, length }) => type === 1 && address >= from && address < from + length,
    );
    if (holds)
      for (const [tag, value] of entries)
        if (tag === 1) names.push(text(holds.offset + address - holds.address + value));
  }
  // The libc of musl is `libc.so` or `libc.musl-<arch>.so.1`; that of glibc is `libc.so.6`.
  if (names.some((name) => /(?:^|\/)(?:ld-musl-|libc\.musl-|libc\.so$)/.test(name))) return 'musl';
  return names.some((name) => /(?:^|\/)(?:ld-linux|libc\.so\.6$)/.test(name)) ? 'glibc' : undefined;
}

export function readBinary(path: string): Binary | undefined {
  const head = Buffer.alloc(4);
  const fd = openSync(path, 'r');
  try {
    if (readSync(fd, head, 0, 4, 0) < 4) return undefined;
  } finally {
    closeSync(fd);
  }
  const known = head.readUInt16BE(0) === 0x4d5a || MAGICS.has(head.readUInt32BE(0));
  return known ? binaryOf(readFileSync(path)) : undefined;
}
const MAGICS = new Set([0x7f454c46, 0xcffaedfe, 0xcefaedfe, 0xcafebabe, 0xcafebabf]);

/**
 * The desktop app is a glibc program (Electron), so a library for musl cannot be loaded. Every
 * Windows runs 32-bit programs, and `ssh2` asks Pageant for a key through one.
 */
export const runsOn = (binary: Binary, target: Target): boolean =>
  binary.platform === target.platform &&
  binary.libc !== 'musl' &&
  (binary.archs.includes(target.arch) || (binary.archs[0] === 'x86' && !binary.library));

export const describe = ({ platform, archs, libc }: Binary): string =>
  `${platform}${libc === 'musl' ? '-musl' : ''} ${archs.join('+')}`;

/** The newest versions that a system has. */
export type LibraryLimits = Readonly<Record<'GLIBC' | 'GLIBCXX' | 'CXXABI', readonly number[]>>;

function newer(found: string, limit: readonly number[]): boolean {
  const parts = found.split('.').map(Number);
  for (const [i, most] of limit.entries()) {
    const part = parts[i] ?? 0;
    if (part !== most) return part > most;
  }
  return parts.length > limit.length;
}

/** Versions over the limit that a program or library asks for. An ELF file holds them as text. */
export function newerThan(limits: LibraryLimits, data: Buffer): string[] {
  if (data.toString('latin1', 0, 4) !== '\x7fELF') return [];
  const asked = new Set(
    data.toString('latin1').match(/\0(?:GLIBC|GLIBCXX|CXXABI)_\d+(?:\.\d+)+(?=\0)/g) ?? [],
  );
  return [...asked]
    .map((name) => name.slice(1))
    .filter((name) => {
      const [kind = '', version = ''] = name.split('_');
      return newer(version, limits[kind as keyof LibraryLimits]);
    })
    .sort();
}
