/** A minidump that a test makes. Its memory holds what a real one would hold: words of a person. */
export interface TestDump {
  /** Epoch seconds. */
  at?: number;
  started?: number;
  pid?: number;
  code?: number;
  /** As Electron writes it: `browser`, `renderer`, `utility`. */
  kind?: string;
  machine?: 9 | 12;
  modules?: { path: string; base: number; size: number }[];
  /** Addresses: where the thread stood, and then who called it. */
  calls?: number[];
  /** In the memory of the stack, the registers and the notes of Crashpad. */
  canary?: string;
}

export const PROGRAM = '/opt/Koda/koda';
const STACK_BASE = 0x7f00_0000;

export function testDump(dump: TestDump = {}): Buffer {
  const {
    at = 1_760_000_000,
    started = at - 90,
    pid = 4_321,
    code = 11,
    kind = 'renderer',
    machine = 9,
    canary = 'KODA-CANARY',
    calls = [0x40_0abc, 0x90_0010],
    modules = [
      { path: PROGRAM, base: 0x40_0000, size: 0x10_0000 },
      { path: '/usr/lib/libc.so.6', base: 0x90_0000, size: 0x1_0000 },
      { path: `/home/${canary}/hook.so`, base: 0xa0_0000, size: 0x1_0000 },
    ],
  } = dump;
  const parts: Buffer[] = [];
  let end = 32 + 6 * 12;
  /** Puts bytes at the end of the file and says where they are. */
  const put = (bytes: Buffer): number => {
    const start = end;
    parts.push(bytes);
    end += bytes.length;
    return start;
  };
  const words = (...values: number[]) => {
    const bytes = Buffer.alloc(values.length * 4);
    values.forEach((value, index) => bytes.writeUInt32LE(value >>> 0, index * 4));
    return bytes;
  };
  const sized = (bytes: Buffer) => put(Buffer.concat([words(bytes.length), bytes]));
  const text = (value: string) => sized(Buffer.from(value, 'utf8'));

  const [pc = 0, ...callers] = calls;
  const context = Buffer.alloc(machine === 9 ? 1_232 : 912, canary);
  context.writeBigUInt64LE(BigInt(pc), machine === 9 ? 0xf8 : 0x108);
  context.writeBigUInt64LE(BigInt(STACK_BASE), machine === 9 ? 0xa0 : 0xf0);
  const memory = Buffer.alloc(callers.length * 64 + 256, canary);
  callers.forEach((address, index) => {
    memory.writeBigUInt64LE(BigInt(STACK_BASE + (index + 1) * 64), index * 64);
    memory.writeBigUInt64LE(BigInt(address), index * 64 + 8);
  });
  memory.fill(0, callers.length * 64, callers.length * 64 + 16);

  const thread = Buffer.alloc(48);
  thread.writeUInt32LE(7, 0);
  thread.writeBigUInt64LE(BigInt(STACK_BASE), 24);
  words(memory.length, put(memory)).copy(thread, 32);
  const rows = modules.map(({ path, base, size }) => {
    const row = Buffer.alloc(108);
    row.writeBigUInt64LE(BigInt(base), 0);
    row.writeUInt32LE(size, 8);
    row.writeUInt32LE(sized(Buffer.from(path, 'utf16le')), 20);
    return row;
  });
  const exception = Buffer.alloc(168);
  exception.writeUInt32LE(7, 0);
  exception.writeUInt32LE(code, 8);
  words(context.length, put(context)).copy(exception, 160);
  const system = Buffer.alloc(56);
  system.writeUInt16LE(machine, 0);

  const notes = [
    ['title', `Chat with ${canary}`],
    ['ptype', kind],
  ].map(([name = '', value = '']) => words(text(name), 1, text(value)));
  const objects = Buffer.concat([words(notes.length), ...notes]);
  const module = Buffer.concat([words(1, 0, 0, 0, 0), words(objects.length, put(objects))]);
  const list = Buffer.concat([words(1, 0), words(module.length, put(module))]);
  const crashpad = Buffer.alloc(52);
  words(list.length, put(list)).copy(crashpad, 44);

  const streams: [number, Buffer][] = [
    [3, Buffer.concat([words(1), thread])],
    [4, Buffer.concat([words(rows.length), ...rows])],
    [6, exception],
    [7, system],
    [15, words(24, 3, pid, started, 0, 0)],
    [0x4350_0001, crashpad],
  ];
  const table = streams.map(([type, bytes]) => words(type, bytes.length, put(bytes)));
  return Buffer.concat([words(0x504d_444d, 0xa793, 6, 32, 0, at, 0, 0), ...table, ...parts]);
}
