import type { PausedEstimate } from '@koda/contracts/entities/memory';
import type { WriteTx } from '../db';
import { KodaError } from '../kernel';
import type { MediaDelivery } from '../provider-net';
import type { KnowledgeDeps } from './ports';
import type { IngestWorker } from './worker';
import type { Item } from './records';
import { approvedScan } from './consent';
import { digest } from './fetch';
export type Runtime = KnowledgeDeps & { worker: IngestWorker };
export class Pause extends Error {
  constructor(
    readonly estimate: PausedEstimate,
    readonly warning = 'knowledge.budget_paused',
    readonly remainder?: string,
  ) {
    super('knowledge.budget_paused');
  }
}
export const interruptedMedia = 'agents.indexing.mediaInterrupted';
export function interrupted() {
  return new Pause({ reason: 'confirm', tokens: 0, costMicro: null }, interruptedMedia);
}
const prefix = (id: string) => 'knowledge-media:' + id + ':';
const pending = (id: string) => prefix(id) + 'pending';
export function requireSettledMedia(d: KnowledgeDeps, id: string) {
  if (d.meta.get(pending(id)) !== undefined) throw interrupted();
}
export function copyCheckpoints(d: KnowledgeDeps, tx: WriteTx, from: Item, to: Item) {
  const source = prefix(from.id);
  tx.conn
    .prepare(
      `INSERT INTO kernel_meta(key,value,updated_at)
 SELECT ? || substr(key,?),value,updated_at FROM kernel_meta WHERE key GLOB ?`,
    )
    .run(prefix(to.id), source.length + 1, source + '*');
  if (d.meta.get(pending(to.id)) !== undefined) return true;
  // Detached sources have no receipt to copy, but still need the retry decision.
  if (from.warning_codes !== JSON.stringify([interruptedMedia])) return false;
  d.meta.set(tx, pending(to.id), true);
  return true;
}
export function releaseAttempt(tx: WriteTx, id: string) {
  tx.conn.prepare('DELETE FROM kernel_meta WHERE key=?').run(pending(id));
}

export interface Task {
  d: Runtime;
  i: Item;

  signal: AbortSignal;
  warnings: Set<string>;
}
function stamp(ms: number) {
  return new Date(ms).toISOString().slice(11, 19);
}
export function needsReading(mime: string, images: string, media: boolean) {
  const kind =
    mime.startsWith('image/') && images === 'off'
      ? 'image'
      : /^(audio|video)\//.test(mime) && !media
        ? 'media'
        : null;
  if (kind) throw new KodaError('knowledge.needs_reading', { params: { kind } });
}
export function clearCheckpoints(d: KnowledgeDeps, id: string) {
  d.db.conn.prepare('DELETE FROM kernel_meta WHERE key GLOB ?').run(prefix(id) + '*');
}
async function paid(
  task: Task,
  modelId: string,
  purpose: 'ocr' | 'transcription',
  amount: number,
  bytes: Uint8Array,
  part: number,
  read: (delivery: MediaDelivery) => Promise<string>,
) {
  const { i, d, signal } = task;
  const hash = digest(JSON.stringify([modelId, purpose, digest(bytes), part]));
  const key = prefix(i.id) + hash;
  const cached = d.meta.get(key);
  if (typeof cached === 'string') return cached;
  const args = { modelId, purpose, amount, agentId: i.agent_id };
  if (!(await d.permit(args)))
    throw new Pause({
      reason: 'budget',
      purpose,
      ...(purpose === 'ocr' ? { pages: amount } : { durationMs: amount }),
      modelId,
      tokens: 0,
      costMicro: d.estimateCost(args),
    });
  signal.throwIfAborted();
  d.db.write((tx) => {
    requireSettledMedia(d, i.id);
    d.meta.set(tx, pending(i.id), hash);
  });
  const delivery = { possibleCharge: false };
  try {
    const text = await read(delivery);
    // The gateway may have committed usage even if redaction or storage now fails.
    delivery.possibleCharge = true;
    signal.throwIfAborted();
    const result = d.redactor.redact(text).text;
    d.db.write((tx) => {
      d.meta.set(tx, key, result);
      releaseAttempt(tx, i.id);
    });
    return result;
  } catch (error) {
    signal.throwIfAborted();
    if (delivery.possibleCharge) throw interrupted();
    d.db.write((tx) => releaseAttempt(tx, i.id));
    throw error;
  }
}
async function recognise(task: Task, image: Uint8Array, mime: string, page: number) {
  const { d, i, signal } = task;
  if (i.read_images === 'local') return d.embeddings.ocr(image, signal);
  const modelId = i.ocr_model_id;
  if (!modelId || !d.vision(modelId)) throw new KodaError('knowledge.ocr_model_invalid');
  return paid(task, modelId, 'ocr', 1, image, page, (delivery) =>
    d.recognise({ agentId: i.agent_id, modelId, image, mime, signal, delivery }),
  );
}
export async function pdfText(task: Task, bytes: Uint8Array) {
  const { d, i, signal } = task;
  const pages = (await d.media.pdf(bytes, undefined, signal))
    .split('\f')
    .map((text) => text.trim());
  const amount = pages.filter((t) => !t).length;
  if (i.read_images === 'model' && amount > 200) {
    const modelId = i.ocr_model_id!;
    const costMicro = d.estimateCost({ agentId: i.agent_id, modelId, purpose: 'ocr', amount });
    const estimateId = digest(
      JSON.stringify([i.id, 'ocr', digest(bytes), modelId, amount, costMicro]),
    );
    if (!approvedScan(d, i.id, estimateId))
      throw new Pause({
        reason: 'confirm',
        purpose: 'ocr',
        pages: amount,
        tokens: 0,
        costMicro,
        modelId,
        estimateId,
      });
  }
  for (const [index, text] of pages.entries()) {
    if (text) continue;
    if (i.read_images === 'off') {
      task.warnings.add('knowledge.no_text_layer');
      continue;
    }
    const page = index + 1;
    const image = await d.worker.render(bytes, page, signal);
    const value = await recognise(task, image, 'image/png', page);
    if (value.trim()) pages[index] = '# page ' + page + ' (recognised)\n' + value;
  }
  return pages.join('\n\n');
}
export async function imageText(task: Task, bytes: Uint8Array) {
  const image = await task.d.media.image(bytes, 'model-image', task.signal);
  const value = await recognise(task, image.data, image.mime, 1);
  return value.trim() ? '# image (recognised)\n' + value : '';
}
export async function transcript(task: Task, bytes: Uint8Array, mime: string) {
  const { d, i, signal } = task,
    agentId = i.agent_id;
  const model = d.voicePaths(agentId).transcription;
  if (!model) throw new KodaError('voice.unavailable');
  const clips = /^audio\/(x-)?wav$/.test(mime)
    ? await d.worker.wav(bytes, signal)
    : d.demux({ bytes, mime, signal });
  const parts: string[] = [];
  let end = 0;
  for await (const clip of clips) {
    const { startMs, endMs, audio } = clip;
    signal.throwIfAborted();
    const duration = endMs - startMs;
    if (startMs < end || !(duration > 0 && duration <= 600000) || endMs > 14400000)
      throw new KodaError('knowledge.too_large');
    end = endMs;
    const text = await paid(task, model, 'transcription', duration, audio, startMs, (delivery) =>
      d.transcribeSegment({
        modelId: model,
        agentId,
        audio,
        delivery,
        mime: 'mime' in clip && typeof clip.mime === 'string' ? clip.mime : 'audio/wav',
        signal,
      }),
    );
    if (text.trim()) parts.push('# ' + stamp(startMs) + ' – ' + stamp(endMs) + '\n' + text);
  }
  return parts.join('\n\n');
}
