import { parentPort } from 'node:worker_threads';
import { chunks } from './chunks.ts';
import { Request } from './worker-schema.ts';

async function render(bytes: Uint8Array, page: number) {
  const { getDocumentProxy, renderPageAsImage } = await import('unpdf');
  const pdf = await getDocumentProxy(bytes, {
    useSystemFonts: false,
    disableFontFace: true,
    verbosity: 0,
  });
  try {
    return await renderPageAsImage(pdf, page, {
      scale: 150 / 72,
      canvasImport: () => import('@napi-rs/canvas'),
      maxCanvasPixels: 33_554_432,
    });
  } finally {
    await pdf.loadingTask.destroy();
  }
}
function untar(bytes: Uint8Array) {
  const files = [];
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = 0; offset + 512 <= data.length;) {
    const header = data.subarray(offset, offset + 512);
    if (!header.some(Boolean)) break;
    const field = (at: number, size: number) =>
      header
        .toString('utf8', at, at + size)
        .split('\0')[0]!
        .trim();
    const checksum = header.reduce((n, b, i) => n + (i >= 148 && i < 156 ? 32 : b), 0);
    if (checksum !== parseInt(field(148, 8), 8)) throw new Error();
    const size = parseInt(field(124, 12), 8);
    const name = [field(345, 155), field(0, 100)].filter(Boolean).join('/');
    offset += 512;
    if (
      !Number.isSafeInteger(size) ||
      size < 0 ||
      size + offset > data.length ||
      files.length >= 500
    )
      throw new Error();
    if (![0, 48, 53].includes(header[156]!)) throw new Error();
    if (header[156] !== 53) files.push({ name, bytes: data.subarray(offset, offset + size) });
    offset += Math.ceil(size / 512) * 512;
  }
  return files;
}
function segments(bytes: Uint8Array) {
  const data = Buffer.from(bytes);
  if (
    data.toString('ascii', 0, 4) !== 'RIFF' ||
    data.toString('ascii', 8, 16) !== 'WAVEfmt ' ||
    data.readUInt16LE(20) !== 1
  )
    throw new Error();
  const stride = data.readUInt16LE(32),
    rate = data.readUInt32LE(28);
  if (!rate || !stride || rate % stride) throw new Error();
  let at = 12;
  while (at + 8 < data.length && data.toString('ascii', at, at + 4) !== 'data') {
    const size = data.readUInt32LE(at + 4);
    at += 8 + size + (size % 2);
  }
  const size = data.readUInt32LE(at + 4);
  if (!size || size > rate * 14400 || size % stride || at + 8 + size > data.length)
    throw new Error();
  const result = [];
  for (let start = 0; start < size; start += rate * 600) {
    const end = Math.min(start + rate * 600, size);
    const audio = Buffer.concat([
      data.subarray(0, 44),
      data.subarray(at + 8 + start, at + 8 + end),
    ]);
    audio.writeUInt32LE(audio.length - 8, 4);
    audio.writeUInt32LE(16, 16);
    audio.write('data', 36);
    audio.writeUInt32LE(end - start, 40);
    result.push({ audio, startMs: (start * 1000) / rate, endMs: (end * 1000) / rate });
  }
  return result;
}
parentPort?.on('message', async (raw: unknown) => {
  try {
    const task = Request.parse(raw);
    switch (task.op) {
      case 'chunk':
        return parentPort?.postMessage(chunks(task.text, task.title, task.format, task.language));
      case 'render':
        return parentPort?.postMessage(await render(task.bytes, task.page));
      case 'tar':
        return parentPort?.postMessage(untar(task.bytes));
      case 'wav':
        return parentPort?.postMessage(segments(task.bytes));
    }
  } catch {
    parentPort?.postMessage(null);
  }
});
