import { parentPort } from 'node:worker_threads';
import { audioMetadata, pcmWaveform } from './audio.ts';
import { markdown, pdfDocument, pdfText } from './documents.ts';
import { MediaTask } from './media-schema.ts';
import { dimensions, render } from './rendition.ts';
import { sniff } from './sniff.ts';

async function inspect(bytes: Uint8Array, name: string) {
  const info = await sniff(bytes, name);
  if (info.mime.startsWith('image/')) {
    try {
      return { ...info, ...(await dimensions(bytes)) };
    } catch {
      throw new Error('upload.image_too_large');
    }
  }
  if (info.mime === 'application/pdf') {
    const doc = await pdfDocument(bytes);
    try {
      return { ...info, pageCount: doc.numPages };
    } finally {
      await doc.loadingTask.destroy();
    }
  }
  if (info.mime.startsWith('audio/') || info.mime === 'video/webm') {
    const audio = await audioMetadata(bytes, info.mime).catch(() => ({}));
    return { ...info, ...audio };
  }
  return info;
}

async function run(input: MediaTask) {
  switch (input.task) {
    case 'inspect':
      return input.probe ? sniff(input.bytes, input.name) : inspect(input.bytes, input.name);
    case 'image':
      return render(input.bytes, input.kind);
    case 'wave':
      return pcmWaveform(input.bytes);
    case 'pdf':
      return pdfText(input.bytes, input.pages);
    case 'markdown':
      return markdown(input.bytes, input.format);
  }
}

parentPort?.on('message', async (message: unknown) => {
  const task = MediaTask.safeParse(message);
  try {
    if (!task.success) throw new Error();
    const value = await run(task.data);
    parentPort?.postMessage({ ok: true, value });
  } catch (error) {
    const image = error instanceof Error && error.message === 'upload.image_too_large';
    const wave = task.success && task.data.task === 'wave';
    parentPort?.postMessage({
      ok: false,
      code: image ? 'upload.image_too_large' : wave ? 'voice.unavailable' : 'upload.not_found',
    });
  }
});
