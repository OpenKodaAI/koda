import type { CrashProcess, NativeFrame } from '@koda/contracts/security/crash-envelope';

/**
 * Reads of a minidump what an envelope may say (L29 §5.9.2, L01 §3.6): which program crashed, how,
 * and where its crashing thread was. A dump holds the memory of the process, so nothing else of it
 * leaves this file. It is a file from outside: each read is checked against its end and each list
 * has a limit, and one that does not fit gives nothing.
 */
export interface MinidumpFacts {
  process: CrashProcess;
  pid: number | null;
  /** Unix milliseconds. */
  at: number;
  uptimeMs: number | null;
  /** The code of the system: a signal, an NTSTATUS or a Mach exception. */
  code: number;
  program: string;
  frames: NativeFrame[];
}

export const MINIDUMP_MAX_BYTES = 64 * 1_048_576;
const STREAMS_MAX = 128;
const MODULES_MAX = 4_096;
const THREADS_MAX = 4_096;
const NAME_MAX = 8_192;
const FRAMES_MAX = 50;
const ANNOTATIONS_MAX = 256;

const SIGNATURE = 0x504d_444d;
const STREAM = { threads: 3, modules: 4, exception: 6, system: 7, misc: 15, crashpad: 0x4350_0001 };
const THREAD_BYTES = 48;
const MODULE_BYTES = 108;
/** Where the registers of a frame are in the context of a processor. */
const REGISTERS = {
  9: { pc: 0xf8, frame: 0xa0, bytes: 0x100 },
  12: { pc: 0x108, frame: 0xf0, bytes: 0x110 },
} as const;

class NotADump extends Error {}

/** A part of the file. No read of it leaves it. */
class Part {
  constructor(
    private readonly file: Buffer,
    private readonly start: number,
    readonly size: number,
  ) {
    if (start < 0 || size < 0 || start + size > file.length) throw new NotADump();
  }

  private at(offset: number, bytes: number): number {
    if (offset < 0 || offset + bytes > this.size) throw new NotADump();
    return this.start + offset;
  }
  u16 = (offset: number) => this.file.readUInt16LE(this.at(offset, 2));
  u32 = (offset: number) => this.file.readUInt32LE(this.at(offset, 4));
  u64 = (offset: number) => this.file.readBigUInt64LE(this.at(offset, 8));
  text = (offset: number, bytes: number, encoding: 'utf8' | 'utf16le') =>
    this.file.toString(encoding, this.at(offset, bytes), this.at(offset, bytes) + bytes);

  /** The part that a size and an address in the file, at `offset` of this one, point to. */
  part = (offset: number) => new Part(this.file, this.u32(offset + 4), this.u32(offset));
  /** The part behind the address at `offset`, which starts with its own size. */
  sized(offset: number, max: number): Part {
    const start = this.u32(offset);
    const size = new Part(this.file, start, 4).u32(0);
    if (size > max) throw new NotADump();
    return new Part(this.file, start + 4, size);
  }
}

const count = (part: Part, max: number, bytes: number): number => {
  const found = part.u32(0);
  if (found > max || found * bytes > part.size) throw new NotADump();
  return found;
};

function streamsOf(file: Buffer): Map<number, Part> {
  const head = new Part(file, 0, 32);
  if (head.u32(0) !== SIGNATURE) throw new NotADump();
  const total = head.u32(8);
  if (total > STREAMS_MAX) throw new NotADump();
  const table = new Part(file, head.u32(12), total * 12);
  const streams = new Map<number, Part>();
  for (let index = 0; index < total; index += 1) {
    const type = table.u32(index * 12);
    if (!streams.has(type)) streams.set(type, table.part(index * 12 + 4));
  }
  return streams;
}

interface Module {
  base: bigint;
  end: bigint;
  path: string;
}
function modulesOf(list: Part): Module[] {
  const total = count(list, MODULES_MAX, MODULE_BYTES);
  // Some writers put four bytes after the number, so that the rows start at a multiple of eight.
  const first = list.size - total * MODULE_BYTES;
  return Array.from({ length: total }, (_, index) => {
    const row = first + index * MODULE_BYTES;
    const base = list.u64(row);
    const name = list.sized(row + 20, NAME_MAX);
    return {
      ...{ base, end: base + BigInt(list.u32(row + 8)) },
      path: name.text(0, name.size, 'utf16le'),
    };
  });
}

/** The memory of the stack of a thread, with the address where it was. */
function stackOf(threads: Part, thread: number): { base: bigint; memory: Part } | undefined {
  const total = count(threads, THREADS_MAX, THREAD_BYTES);
  const first = threads.size - total * THREAD_BYTES;
  for (let index = 0; index < total; index += 1) {
    const row = first + index * THREAD_BYTES;
    if (threads.u32(row) === thread)
      return { base: threads.u64(row + 24), memory: threads.part(row + 32) };
  }
  return undefined;
}

/**
 * The calls of the crashing thread: where it stood, and then the chain of its saved frame pointers.
 * It ends at the first that is not one. Words of the stack that only look like an address of code
 * are not told, because they would be guesses.
 */
function callsOf(streams: Map<number, Part>, exception: Part): bigint[] {
  const machine = streams.get(STREAM.system)?.u16(0);
  const registers = machine === 9 || machine === 12 ? REGISTERS[machine] : undefined;
  if (registers === undefined) return [];
  const context = exception.part(160);
  if (context.size < registers.bytes) return [];
  const calls = [context.u64(registers.pc)];
  const threads = streams.get(STREAM.threads);
  const stack = threads && stackOf(threads, exception.u32(0));
  let frame = context.u64(registers.frame);
  while (stack && calls.length < FRAMES_MAX) {
    const offset = frame - stack.base;
    if (offset < 0n || offset + 16n > BigInt(stack.memory.size) || frame % 8n !== 0n) break;
    const back = stack.memory.u64(Number(offset) + 8);
    if (back === 0n) break;
    calls.push(back);
    const next = stack.memory.u64(Number(offset));
    // A frame of a caller is always above the one of its call.
    if (next <= frame) break;
    frame = next;
  }
  return calls;
}

function frameAt(address: bigint, modules: readonly Module[]): NativeFrame {
  const found = modules.find(({ base, end }) => address >= base && address < end);
  return found
    ? { path: found.path, offset: Number(address - found.base) }
    : { path: '', offset: -1 };
}

const PROCESSES: Readonly<Record<string, CrashProcess>> = {
  browser: 'main',
  renderer: 'renderer',
  'gpu-process': 'gpu',
  utility: 'utility',
};

/** The kind of the process, as Electron notes it for Crashpad. No other note is read. */
function processOf(info: Part | undefined): CrashProcess {
  if (!info || info.size < 52) return 'unknown';
  const list = info.part(44);
  if (list.size === 0) return 'unknown';
  const total = count(list, MODULES_MAX, 12);
  for (let index = 0; index < total; index += 1) {
    const notes = list.part(4 + index * 12 + 4).part(20);
    const rows = notes.size === 0 ? 0 : count(notes, ANNOTATIONS_MAX, 12);
    for (let row = 0; row < rows; row += 1) {
      const name = notes.sized(4 + row * 12, NAME_MAX);
      if (!['ptype', 'process_type'].includes(name.text(0, name.size, 'utf8'))) continue;
      const value = notes.sized(4 + row * 12 + 8, NAME_MAX);
      const kind = value.text(0, value.size, 'utf8').replace(/\0.*$/s, '');
      if (Object.hasOwn(PROCESSES, kind)) return PROCESSES[kind] ?? 'unknown';
    }
  }
  return 'unknown';
}

/** What is in the dump, or undefined for a file that is none, is cut off or is too large. */
export function parseMinidump(file: Buffer): MinidumpFacts | undefined {
  if (file.length > MINIDUMP_MAX_BYTES) return undefined;
  try {
    const streams = streamsOf(file);
    const exception = streams.get(STREAM.exception);
    const list = streams.get(STREAM.modules);
    if (!exception || !list) return undefined;
    const modules = modulesOf(list);
    const at = new Part(file, 0, 32).u32(20) * 1_000;
    const misc = streams.get(STREAM.misc);
    const flags = misc ? misc.u32(4) : 0;
    const started = misc && (flags & 2) !== 0 ? misc.u32(12) * 1_000 : 0;
    return {
      process: processOf(streams.get(STREAM.crashpad)),
      pid: misc && (flags & 1) !== 0 ? misc.u32(8) : null,
      at,
      uptimeMs: started > 0 && started <= at ? at - started : null,
      code: exception.u32(8),
      // The first module is the program itself.
      program: modules[0]?.path ?? '',
      frames: callsOf(streams, exception).map((address) => frameAt(address, modules)),
    };
  } catch (error) {
    if (error instanceof NotADump) return undefined;
    throw error;
  }
}
