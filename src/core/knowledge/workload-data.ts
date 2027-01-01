export { pdf, reportPdf } from '../../../test/fixtures/scanned-pdf';

export function pcm(seconds: number) {
  const n = seconds * 32000,
    buf = Buffer.alloc(n + 44);
  buf.write('RIFF');
  buf.writeUInt32LE(n + 36, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16000, 24);
  buf.writeUInt32LE(32000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n, 40);
  return buf;
}
