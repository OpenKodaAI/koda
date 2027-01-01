import { extname } from 'node:path';
import { KodaError } from '../kernel';
import { isOffice } from '../uploads';
import type { Format } from './chunks';
import { pdfText, imageText, transcript, needsReading, type Task } from './media';

export function supported(mime: string) {
  return (
    isOffice(mime) ||
    /^(text\/|application\/(zip|x-tar|pdf|json|xml|toml|yaml)$|image\/(png|jpeg|webp|tiff|heic|heif)$|audio\/|video\/)/.test(
      mime,
    )
  );
}
async function markdown(
  task: Task,
  title: string,
  mime: string,
  bytes: Uint8Array,
): Promise<{ text: string; format?: Format; language?: string }> {
  const { d, i, signal } = task;
  needsReading(mime, i.read_images, !!i.transcribe_media);
  if (!supported(mime)) throw new KodaError('knowledge.unsupported_type');
  if (mime === 'application/pdf') return { text: await pdfText(task, bytes) };
  if (mime.startsWith('image/')) return { text: await imageText(task, bytes) };
  if (/^(audio|video)\//.test(mime)) return { text: await transcript(task, bytes, mime) };
  if (mime === 'text/html') return { text: await d.media.markdown(bytes, 'html', signal) };
  if (isOffice(mime)) {
    const docx = mime.includes('wordprocessingml');
    return {
      text: await d.media.markdown(bytes, docx ? 'docx' : 'office', signal),
      format: docx ? 'markdown' : 'office',
    };
  }
  const language = extname(title).slice(1).toLowerCase();
  const structured = /^(yaml|yml|toml|json|xml)$/.test(language) || mime.startsWith('application/');
  if (structured && bytes.length > 1_000_000) throw new KodaError('knowledge.too_large');
  const text = new TextDecoder('utf8', { fatal: true }).decode(bytes);
  if (mime === 'text/csv') return { text, format: 'csv' };
  if (mime === 'text/tab-separated-values') return { text, format: 'tsv' };
  if (structured || !['text/plain', 'text/markdown'].includes(mime))
    return { text, format: 'code', language: language.replace(/[^a-z0-9+]/g, '').slice(0, 32) };
  return { text };
}
export async function convert(task: Task, title: string, mime: string, bytes: Uint8Array) {
  const { d, signal } = task;
  const result = await markdown(task, title, mime, bytes);
  const text = d.redactor.redact(result.text).text.trim();
  if (!text) throw new KodaError('knowledge.empty');
  const name = mime === 'text/html' ? (/^# (.+)$/m.exec(text)?.[1] ?? title).slice(0, 4096) : title;
  const chunks = await d.worker.chunk(
    text,
    name,
    result.format ?? 'markdown',
    result.language,
    signal,
  );
  if (!chunks.length) throw new KodaError('knowledge.empty');
  return { title: name, chunks };
}
