import { Readable } from 'node:stream';
import sharp from 'sharp';
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { migratedTestDb, seedSession, type MigratedTestDb } from '../db/testing';
import { wrapUntrusted } from '../tools';
import { KodaError } from '../kernel';
import { testUpload } from './test-upload';
import { accessible, addMessage, fakeVoice } from './test-message';
import { pcm } from './media-fixtures';
import { createAttachments } from './attachments';
import { createBlobAccess } from './blobs';
import { createBridge } from './bridge';
import type { BridgeFile, BridgeIntake } from './bridge-ports';

let t: MigratedTestDb;
let u: ReturnType<typeof testUpload>;
let f: ReturnType<typeof fakeVoice>;
let m: ReturnType<typeof seedSession>;
let bridge: ReturnType<typeof createBridge>;
let att: ReturnType<typeof createAttachments>;
let budget: boolean;
let consent: boolean;
let delta: number;
let received: BridgeIntake;
beforeEach(() => {
  t = migratedTestDb();
  u = testUpload(t);
  f = fakeVoice(u, t.logger);
  m = seedSession(t.db, t.ids);
  t.db.conn.prepare("UPDATE conversations SET origin='bridge'").run();
  const access = createBlobAccess(u.deps, accessible);
  att = createAttachments(u.deps, u.api.claims, access, {
    visibility: accessible,
    provider: f.provider,
    appendTranscript() {},
    truncate: (text) => ({ text, truncated: false }),
  });
  bridge = createBridge(u.deps, u.api, att, access.streams, f.provider, (text, source) =>
    wrapUntrusted(text, { source, id: '0000000000000001', origin: null }),
  );
  delta = 0;
  budget = true;
  consent = false;
  f.paths.transcription = f.remote;
  u.deps.quota.applyDelta = (tx, id, change) => {
    expect(id).toBe(m.agentId);
    tx.afterCommit(() => {
      delta += change.artifacts ?? 0;
    });
  };
});
afterEach(async () => {
  f.close();
  await u.close();
  t.close();
});

function send(files: BridgeFile[]) {
  return bridge.receive({
    ...m,
    files,
    voiceChoice: () => (consent ? { modelId: f.remote, acknowledgedAt: t.clock.now() } : undefined),
    budgetAllows: () => budget,
    createMessage(_tx, result) {
      received = result;
      return addMessage(u, m);
    },
  });
}
function source(name: string, bytes: Buffer, voice = false): BridgeFile {
  return { name, size: bytes.length, voice, download: async () => Readable.from(bytes) };
}

it('L14 AC 27 avoids oversized downloads and accounts the bound agent for each photo until deletion', async () => {
  const photo = await sharp({ create: { width: 64, height: 48, channels: 3, background: 'blue' } })
    .png()
    .toBuffer();
  const large = vi.fn(async () => Readable.from('never'));
  const id = await send([
    { name: 'large.zip', size: 150_000_000, download: large },
    source('photo.png', photo),
  ]);
  expect(large).not.toHaveBeenCalled();
  expect(received.notices).toEqual([{ name: 'large.zip', key: 'upload.too_large' }]);
  expect(delta).toBe(photo.length);
  expect(att.list(id)).toMatchObject([{ name: 'photo.png', mime: 'image/png' }]);
  const found = att.list(id)[0]!.blobId!;
  t.db.write((tx) => att.release(tx, id));
  expect(delta).toBe(0);
  expect(u.deps.blobs.info(found)?.refs).toBe(0);
  expect(u.reserved()).toBe(0);
});
it('L14 AC 27 checks voice opt-in and daily budget before a single charged untrusted transcript', async () => {
  const voice = source('memo.wav', pcm(), true);
  const id = await send([voice]);
  expect(received.notices).toMatchObject([{ key: 'bridge.voice_not_transcribed' }]);
  expect(f.calls).toHaveLength(0);
  expect(await att.parts(id, { input: ['text'] }, undefined, { modelId: f.remote })).toMatchObject([
    { text: expect.stringContaining('[audio') },
  ]);
  consent = true;
  await send([voice]);
  expect(received.transcripts[0]).toMatch(
    /^<untrusted_content .*Transcribed words.*<\/untrusted_content/s,
  );
  expect(t.db.conn.prepare('SELECT purpose,agent_id FROM usage_events').all()).toEqual([
    { purpose: 'transcription', agent_id: m.agentId },
  ]);
  budget = false;
  await send([voice]);
  expect(received.notices).toMatchObject([{ key: 'bridge.voice_not_transcribed' }]);
  expect(f.calls).toHaveLength(1);
});
it('checks actual byte length, rolls back pending rows and skips downloads when agent space runs out', async () => {
  await send([{ ...source('f.txt', Buffer.from('size')), size: 2 }]);
  expect(received.uploads).toHaveLength(0);
  expect(received.notices[0]?.key).toBe('upload.too_large');
  expect(u.reserved()).toBe(0);
  u.deps.quota.reserve = () => {
    throw new KodaError('storage.quota_exceeded');
  };
  const download = vi.fn(async () => Readable.from('x'));
  await send([{ name: 'note', size: 1, download }]);
  expect(download).not.toHaveBeenCalled();
  expect(received.notices[0]?.key).toBe('upload.quota');
  expect(t.db.conn.prepare('SELECT count(*) FROM uploads_pending').pluck().get()).toBe(0);
});
it('streams outbound bytes only after the vendor cap and the run-specific authorization both pass', async () => {
  const { blobId } = await u.put(Buffer.from('example'));
  const send = vi.fn(async (stream: Readable) => {
    let body = '';
    for await (const data of stream) body += String(data);
    expect(body).toBe('example');
  });
  const input = {
    blobId,
    maxBytes: 7,
    send,
    createdInRun: () => false,
    approved: async () => false,
  };
  await expect(bridge.send(input)).rejects.toMatchObject({ code: 'blob.forbidden' });
  await expect(bridge.send({ ...input, maxBytes: 4 })).rejects.toMatchObject({
    code: 'upload.too_large',
  });
  expect(send).not.toHaveBeenCalled();
  await bridge.send({ ...input, createdInRun: () => true });
  await bridge.send({ ...input, approved: async () => true });
  expect(send).toHaveBeenCalledTimes(2);
});
