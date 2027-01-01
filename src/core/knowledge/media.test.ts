import { it, expect, afterEach, vi } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { harness, caller } from './test-harness';
import { KnowledgeIdSchema } from '@koda/contracts/entities/knowledge';
import { createKnowledge } from './index';
import { writeZip } from '../storage';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { makeCanary } from '../../../test/canaries';
import { pdf, pcm } from './workload-data';
const clean: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const done of clean.splice(0).reverse()) await done();
});
function setup() {
  const t = migratedTestDb(),
    run = seedToolRun(t),
    h = harness(t, run, clean);
  const k = createKnowledge(h.d);
  clean.push(k.close);
  const s = k.service;
  async function file(name: string, mime: string, bytes: Uint8Array | string, opts: object = {}) {
    const uploads = [await h.upload(name, mime, bytes)];
    const result = await s.addFiles({ agentId: run.agentId, uploads, ...opts }, caller);
    const id = KnowledgeIdSchema.parse(result.value.items[0]?.id);
    await h.drain();
    return s.get({ id }, caller);
  }
  return { ...h, k, s, file };
}
it('L13 AC 1: production workers convert PDF, HTML, DOCX and CSV and persist their Markdown', async () => {
  const h = setup();
  const file = join(h.t.dir, 'fixture.docx');
  await writeZip(file, [
    {
      name: '[Content_Types].xml',
      bytes: Buffer.from(
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      ),
    },
    {
      name: 'word/document.xml',
      bytes: Buffer.from(
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Postal city</w:t></w:r></w:p></w:body></w:document>',
      ),
    },
  ]);
  const statuses = [
    await h.file('one.pdf', 'application/pdf', pdf(2)),
    await h.file(
      'two.html',
      'text/html',
      '<article><h1>Heading</h1><p>Postal city page</p></article>',
    ),
    await h.file('three.docx', 'application/zip', await readFile(file)),
    await h.file('four.csv', 'text/csv', 'a,b\nPostal,city'),
  ];
  expect(statuses.map((i) => i.status)).toEqual(Array(4).fill('indexed'));
  expect(await h.k.retrieve(h.query)).toHaveLength(4);
});
it('L13 AC 2: empty scans fail, mixed PDFs warn, opted-in scans use recognised headings and provider OCR pauses above 200 pages', async () => {
  const h = setup();
  const empty = await h.file('blank.pdf', 'application/pdf', pdf(1, 1));
  expect(empty).toMatchObject({
    status: 'failed',
    error: { key: expect.stringContaining('knowledge.empty') },
  });
  const partial = await h.file('partial.pdf', 'application/pdf', pdf(2, 1));
  expect(partial.warnings).toContainEqual({
    key: expect.stringContaining('knowledge.no_text_layer'),
  });
  h.d.embeddings.ocr = vi.fn(async () => 'postal recognition');
  const id = KnowledgeIdSchema.parse(empty.id);
  await h.s.setMediaReading({ id, readImages: 'local' }, caller);
  await h.drain();
  expect((await h.k.retrieve(h.query)).some((r) => r.headingPath.includes('(recognised)'))).toBe(
    true,
  );
  const large = await h.file('large.pdf', 'application/pdf', pdf(300, 300), {
    readImages: 'model',
    ocrModelId: 'vision',
  });
  expect(large.paused?.reason).toBe('confirm');
  expect(h.d.recognise).not.toHaveBeenCalled();
  const small = await h.file('small.pdf', 'application/pdf', pdf(2, 2), {
    readImages: 'model',
    ocrModelId: 'vision',
  });
  expect(small.status).toBe('indexed');
  expect(h.d.recognise).toHaveBeenCalledTimes(2);
});
it('L13 AC 3: off rejects an image, enabled reading indexes it and audio transcribes ten-minute segments', async () => {
  const h = setup();
  const { default: sharp } = await import('sharp');
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'blue' } })
    .png()
    .toBuffer();
  await expect(h.file('i.png', 'image/png', png)).rejects.toMatchObject({
    code: 'knowledge.needs_reading',
  });
  h.d.embeddings.ocr = vi.fn(async () => 'invoice');
  expect((await h.file('i.png', 'image/png', png, { readImages: 'local' })).status).toBe('indexed');
  expect((await h.file('audio.wav', 'audio/wav', pcm(601), { transcribeMedia: true })).status).toBe(
    'indexed',
  );
  expect(h.d.transcribeSegment).toHaveBeenCalledTimes(2);
  expect(h.d.transcribeSegment).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({ modelId: 'fixture' }),
  );
});
it('L13 AC 2: a paid OCR budget pause reuses the first page after resume', async () => {
  const t = migratedTestDb(),
    run = seedToolRun(t),
    h = harness(t, run, clean);
  const permit = vi
    .fn(async () => true)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(false);
  const k = createKnowledge({ ...h.d, permit });
  clean.push(k.close);
  const uploads = [await h.upload('scan.pdf', 'application/pdf', pdf(2, 2))];
  const options = { readImages: 'model' as const, ocrModelId: 'vision' };
  const result = await k.service.addFiles({ agentId: run.agentId, uploads, ...options }, caller);
  const id = KnowledgeIdSchema.parse(result.value.items[0]?.id);
  await h.drain();
  expect((await k.service.get({ id }, caller)).paused).toMatchObject({
    reason: 'budget',
    purpose: 'ocr',
    pages: 1,
  });
  expect(h.d.recognise).toHaveBeenCalledTimes(1);
  const first = (await k.service.get({ id }, caller)).paused?.estimateId;
  await k.service.resume({ id, confirmEstimate: true, estimateId: first }, caller);
  await h.drain();
  const second = (await k.service.get({ id }, caller)).paused?.estimateId;
  await expect(
    k.service.resume({ id, confirmEstimate: true, estimateId: first }, caller),
  ).rejects.toMatchObject({ code: 'knowledge.not_paused' });
  expect(second).toMatch(/^[0-9a-f]{64}$/);
  expect(second).not.toBe(first);
  expect(h.d.recognise).toHaveBeenCalledTimes(1);
  await k.service.resume({ id, confirmEstimate: true, estimateId: second }, caller);
  await h.drain();
  expect((await k.service.get({ id }, caller)).status).toBe('indexed');
  expect(h.d.recognise).toHaveBeenCalledTimes(2);
  expect(
    t.db.conn
      .prepare("SELECT count(*) FROM kernel_meta WHERE key GLOB 'knowledge-media:*'")
      .pluck()
      .get(),
  ).toBe(0);
});
it('L13 §6: losing the second checkpoint after a paid reply cannot replay it automatically', async () => {
  const h = setup();
  const marker = makeCanary();
  h.redactor.addSecret('sec_canary', 'canary', 'api-key', marker);
  const read = vi
    .mocked(h.d.recognise)
    .mockResolvedValueOnce('Completed page ' + marker)
    .mockResolvedValueOnce('Second page');
  const save = h.d.meta.set;
  h.d.meta.set = (tx, key, value) => {
    save(tx, key, value);
    if (value === 'Second page') throw new Error('checkpoint transaction failed');
  };
  const item = await h.file('scan.pdf', 'application/pdf', pdf(2, 2), {
    readImages: 'model',
    ocrModelId: 'vision',
  });
  const id = KnowledgeIdSchema.parse(item.id);
  const entries = () =>
    h.t.db.conn
      .prepare('SELECT value FROM kernel_meta WHERE key GLOB ?')
      .pluck()
      .all('knowledge-media:' + id + ':*');
  expect(item).toMatchObject({
    status: 'indexing',
    paused: { reason: 'confirm', costMicro: null },
  });
  expect(entries()).toHaveLength(2);
  const saved = JSON.stringify(entries());
  expect(saved).toContain('Completed page');
  expect(saved.includes(marker)).toBe(false);
  expect(saved).not.toContain('Second page');
  await h.s.setMediaReading({ id, readImages: 'model', ocrModelId: 'other' }, caller);
  await h.drain();
  expect((await h.s.get({ id }, caller)).paused?.reason).toBe('confirm');
  expect(read).toHaveBeenCalledTimes(2);
  await h.s.remove({ ids: [id] }, caller);
  await h.drain();
  expect(entries()).toEqual([]);
});

it('L13 AC 3: forwards codec metadata and closes a demux iterator on a budget pause', async () => {
  const t = migratedTestDb(),
    run = seedToolRun(t),
    h = harness(t, run, clean);
  const close = vi.fn();
  const signal = new AbortController().signal;
  const { transcript, Pause } = await import('./media');
  const { requireItem } = await import('./records');
  const permit = vi.fn(async () => false).mockResolvedValueOnce(true);
  async function* demux() {
    try {
      for (let n = 0; n < 3; n++)
        yield {
          startMs: n * 1000,
          endMs: (n + 1) * 1000,
          audio: Buffer.from([n]),
          mime: 'audio/opus',
        };
    } finally {
      close();
    }
  }
  const d = { ...h.d, worker: h.d.worker!, demux, permit };
  const k = createKnowledge(d);
  clean.push(k.close);
  const item = await k.service.addLink(
    { agentId: run.agentId, url: 'https://example.test/audio' },
    caller,
  );
  const i = requireItem(d, item.value.id);
  const task = { d, i, signal, warnings: new Set<string>() };
  const pending = transcript(task, Buffer.from('fixture'), 'video/webm');
  await expect(pending).rejects.toBeInstanceOf(Pause);
  await expect(pending).rejects.toMatchObject({
    estimate: { reason: 'budget', purpose: 'transcription', durationMs: 1000 },
  });
  expect(h.d.transcribeSegment).toHaveBeenCalledWith(
    expect.objectContaining({ mime: 'audio/opus', agentId: run.agentId, signal }),
  );
  expect(close).toHaveBeenCalledTimes(1);
});

it('L13 AC 2 and 20: approval for 201 pages cannot authorize a million-token embedding', async () => {
  const h = setup();
  await h.model();
  vi.spyOn(h.d.worker!, 'render').mockResolvedValue(Buffer.from('image'));
  h.passageTokens.mockReturnValue(1_000_001);
  vi.spyOn(h.d.worker!, 'chunk').mockResolvedValue([
    { text: 'invoice', tokens: 1_000_001, hash: 'invoice', headingPath: 'page' },
  ]);
  const first = await h.file('scan.pdf', 'application/pdf', pdf(201, 201), {
    readImages: 'model',
    ocrModelId: 'vision',
  });
  const id = KnowledgeIdSchema.parse(first.id);
  const resume = async (estimateId?: string) => {
    await h.s.resume({ id, confirmEstimate: true, estimateId }, caller);
    await h.drain();
    return h.s.get({ id }, caller);
  };
  const second = await resume(first.paused?.estimateId);
  expect(h.d.recognise).toHaveBeenCalledTimes(201);
  expect(h.embed).not.toHaveBeenCalled();
  expect(second.paused).toMatchObject({ purpose: 'embedding', tokens: 1_000_001 });
  expect((await resume(second.paused?.estimateId)).status).toBe('indexed');
  expect(h.d.recognise).toHaveBeenCalledTimes(201);
  expect(h.embed).toHaveBeenCalledTimes(1);
});
