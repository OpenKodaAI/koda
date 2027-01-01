/** The first bytes of programs and libraries, as each system writes them. */
export const elf = (machine: number, loader?: string): Buffer => {
  const data = Buffer.alloc(256);
  data.writeUInt32BE(0x7f454c46, 0);
  data.writeUInt8(2, 4);
  data.writeUInt8(1, 5);
  data.writeUInt16LE(machine, 18);
  data.writeBigUInt64LE(64n, 32);
  data.writeUInt16LE(56, 54);
  if (loader) {
    data.writeUInt16LE(1, 56);
    data.writeUInt32LE(3, 64);
    data.writeBigUInt64LE(128n, 72);
    data.write(loader + '\0', 128, 'latin1');
  }
  return data;
};
export const pe = (machine: number, library = false): Buffer => {
  const data = Buffer.alloc(256);
  data.write('MZ', 0, 'latin1');
  data.writeUInt32LE(128, 0x3c);
  data.write('PE\0\0', 128, 'latin1');
  data.writeUInt16LE(machine, 132);
  data.writeUInt16LE(library ? 0x2000 : 0, 150);
  return data;
};
export const machO = (cpu: number): Buffer => {
  const data = Buffer.alloc(64);
  data.writeUInt32BE(0xcffaedfe, 0);
  data.writeUInt32LE(cpu, 4);
  return data;
};
export const fatMachO = (...cpus: number[]): Buffer => {
  const data = Buffer.alloc(8 + cpus.length * 20);
  data.writeUInt32BE(0xcafebabe, 0);
  data.writeUInt32BE(cpus.length, 4);
  cpus.forEach((cpu, i) => data.writeUInt32BE(cpu, 8 + i * 20));
  return data;
};
export const X64 = { elf: 62, pe: 0x8664, mach: 0x01000007 };
export const ARM64 = { elf: 183, pe: 0xaa64, mach: 0x0100000c };
export const X86_PE = 0x14c;

/** An `app.asar` with these files in it. */
export function asar(files: Record<string, Buffer>): Buffer {
  let at = 0;
  const entries = Object.entries(files).map(([name, data]) => {
    const entry = { size: data.length, offset: String(at) };
    at += data.length;
    return [name, entry] as const;
  });
  const json = Buffer.from(JSON.stringify({ files: Object.fromEntries(entries) }));
  const padded = Math.ceil(json.length / 4) * 4;
  const head = Buffer.alloc(16 + padded);
  head.writeUInt32LE(4, 0);
  head.writeUInt32LE(padded + 8, 4);
  head.writeUInt32LE(padded + 4, 8);
  head.writeUInt32LE(json.length, 12);
  json.copy(head, 16);
  return Buffer.concat([head, ...Object.values(files)]);
}
