/** The least of a header that says for which system and processor a file was built. */
type Arch = 'x64' | 'arm64';

/** ELF, 64 bits, little endian, with no segment: a static program. */
export function elfOf(arch: Arch): Buffer {
  const data = Buffer.alloc(64);
  data.write('\x7fELF', 'latin1');
  data.writeUInt8(2, 4);
  data.writeUInt8(1, 5);
  data.writeUInt16LE(arch === 'x64' ? 62 : 183, 18);
  return data;
}

export function peOf(arch: Arch): Buffer {
  const data = Buffer.alloc(0x100);
  data.write('MZ', 'latin1');
  data.writeUInt32LE(0x80, 0x3c);
  data.write('PE\0\0', 0x80, 'latin1');
  data.writeUInt16LE(arch === 'x64' ? 0x8664 : 0xaa64, 0x84);
  return data;
}

export function machOf(arch: Arch): Buffer {
  const data = Buffer.alloc(32);
  data.writeUInt32LE(0xfeedfacf, 0);
  data.writeUInt32LE(arch === 'x64' ? 0x01000007 : 0x0100000c, 4);
  return data;
}
