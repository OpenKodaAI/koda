import { writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { describe, it, expect } from 'vitest';
import { desktopFixture, upload, type Desktop } from './m4-fixture';
import {
  addScan,
  awaitStatus,
  connectCloud,
  listed,
  ocrLedger,
  paidFolder,
  settled,
  chunks,
} from './m4-knowledge-fixture';
import { startVisionProvider } from '../../../../test/fixtures/knowledge-provider';
import { pdf } from '../../../../test/fixtures/scanned-pdf';
import { pcm } from '../../../../test/fixtures/pcm';
const device = 'device:dev_01JF0000000000000000000000';
const start = desktopFixture(
  () =>
    startVisionProvider(listed, (req) =>
      req.path === '/v1/audio/transcriptions'
        ? { status: 200, json: { text: 'Silver cloud', language: 'english', duration: 1 } }
        : undefined,
    ),
  device,
  ['read', 'chat', 'manage'],
);
function jobs(t: Desktop, id: string) {
  return t.db
    .prepare('SELECT count(*) FROM jobs WHERE dedup_key=?')
    .pluck()
    .get('knowledge:' + id);
}
function transcripts(t: Desktop) {
  return t.db
    .prepare("SELECT status FROM usage_events WHERE purpose='transcription'")
    .pluck()
    .all();
}
describe('L13 AC 2, 3, 4: one reader never bills the other', { timeout: 60000 }, () => {
  it('keeps an unchanged paid scan across two remote requests and a restart', async () => {
    const t = await start();
    const { agent } = await t.chat();
    const model = await connectCloud(t, 'ocr');
    const { id } = await addScan(t, agent.id, 1, model);
    await awaitStatus(t, id, 'indexed');
    const calls = () => t.server.requests.filter((r) => r.path === '/v1/responses').length;
    expect(calls()).toBe(1);
    const before = jobs(t, id),
      initial = chunks(t, id);
    for (let n = 0; n < 2; n++) {
      if (n) await t.restart();
      await t.device(device).knowledge.setMediaReading({ id, transcribeMedia: false });
      expect((await settled(t, id)).status).toBe('indexed');
    }
    expect(calls()).toBe(1);
    expect(ocrLedger(t)).toHaveLength(1);
    expect(jobs(t, id)).toBe(before);
    expect(chunks(t, id)).toEqual(initial);
    await expect(
      t.device(device).knowledge.setMediaReading({ id, reread: true }),
    ).rejects.toMatchObject({ code: 'rpc.forbidden' });
    await t.client.knowledge.setMediaReading({ id, reread: true });
    await settled(t, id);
    expect(calls()).toBe(2);
    expect(ocrLedger(t)).toHaveLength(2);
    await t.client.providers.setModelEnabled({ modelId: model, enabled: false });
    const unchanged = await t
      .device(device)
      .knowledge.setMediaReading({ id, transcribeMedia: false });
    expect(unchanged.value.status).toBe('indexed');
    expect(calls()).toBe(2);
    await expect(t.client.knowledge.setMediaReading({ id, reread: true })).rejects.toMatchObject({
      code: 'knowledge.ocr_model_invalid',
    });
  });
  it('does not repeat an audio charge when image reading is already off', async () => {
    const t = await start();
    const { agent } = await t.chat();
    await connectCloud(t, 'transcription');
    const wav = await upload(t.client, 'lecture.wav', pcm(1));
    const item = (
      await t.client.knowledge.addFiles({
        agentId: agent.id,
        uploads: [wav],
        transcribeMedia: true,
      })
    ).value.items[0]!;
    await awaitStatus(t, item.id, 'indexed');
    expect(transcripts(t)).toEqual(['ok']);
    await t.device(device).knowledge.setMediaReading({ id: item.id, readImages: 'off' });
    expect((await settled(t, item.id)).status).toBe('indexed');
    expect(transcripts(t)).toEqual(['ok']);
  });
  it('removes only the audio transcript from a mixed folder, retaining the paid image', async () => {
    const t = await start();
    const { id, note } = await paidFolder(t, pdf(2, 1));
    await connectCloud(t, 'transcription');
    await writeFile(join(dirname(note), 'sound.wav'), pcm(1));
    await t.client.knowledge.setMediaReading({
      id,
      readImages: 'model',
      ocrModelId: t.model.modelId,
      transcribeMedia: true,
    });
    expect(await settled(t, id)).toMatchObject({ status: 'indexed', skippedCount: 0 });
    expect(transcripts(t)).toEqual(['ok']);
    expect(ocrLedger(t)).toHaveLength(1);
    await t.device(device).knowledge.setMediaReading({ id, transcribeMedia: false });
    expect(await settled(t, id)).toMatchObject({
      status: 'indexed',
      readImages: 'model',
      transcribeMedia: false,
      skippedCount: 1,
    });
    expect(ocrLedger(t)).toHaveLength(1);
    expect(transcripts(t)).toEqual(['ok']);
  });
  it('leaves a pending approval unchanged on an equivalent patch', async () => {
    const t = await start();
    const { id, enable } = await paidFolder(t, pdf(202, 201));
    await enable();
    const previous = (await settled(t, id)).paused;
    expect(previous?.estimateId).toBeDefined();
    await t.device(device).knowledge.setMediaReading({ id, transcribeMedia: false });
    expect((await settled(t, id)).paused).toEqual(previous);
  });
});
