import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { webm } from '../../../../test/fixtures/webm';
import { pcm } from '../../../../test/fixtures/pcm';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, digest, turn, upload, type Desktop } from './m4-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

function owners(t: Desktop, id: string) {
  return t.db
    .prepare('SELECT owner_kind,owner_id FROM blob_refs WHERE blob_id=? ORDER BY owner_id')
    .all(id);
}

const ownedBy = (id: string) => ({ owner_kind: 'attachment', owner_id: id + ':0' });
const answer = turn([{ text: 'I received the attachment.' }]);

async function send(t: Desktop, conversationId: string, uploadId: string, text = '') {
  return (
    await t.client.sessions.send({ conversationId, text, uploadIds: [uploadId], delivery: 'queue' })
  ).value;
}

describe(
  'L06 §3.2 and L14 §5.4 desktop attachment ownership and runner context',
  { timeout: 45_000 },
  () => {
    it.each(['', 'Summarize these notes'])(
      'sends the file to the model once with composer text "%s"',
      async (text) => {
        const t = await desktop();
        const { conversationId } = await t.chat();
        await t.load([answer]);
        const content = 'Ganymede has a magnetic field.';
        const bytes = Buffer.from(content);
        const file = await upload(t.client, 'notes.txt', bytes);
        expect(file).toMatchObject({
          blobId: 'blb_' + digest(bytes),
          sizeBytes: bytes.length,
          mime: 'text/plain',
        });

        const { runId, messageId } = await send(t, conversationId, file.uploadId, text);
        await t.waitForRun(runId);
        const user = (await t.client.messages.list({ conversationId })).items.find(
          (m) => m.id === messageId,
        );
        expect(user?.attachments).toMatchObject([
          { name: file.name, blobId: file.blobId, sizeBytes: bytes.length, mime: file.mime },
        ]);
        const calls = await t.calls();
        expect(calls).toHaveLength(1);
        const prompt = JSON.stringify(calls[0]?.['prompt']);
        expect(prompt.split(content)).toHaveLength(2);
        if (text) expect(prompt).toContain(text);
        expect(prompt).not.toContain(file.uploadId);
        expect(owners(t, file.blobId)).toEqual([ownedBy(messageId)]);
        await expect(send(t, conversationId, file.uploadId, text)).rejects.toMatchObject({
          code: 'upload.not_found',
        });
        expect(
          (await t.client.messages.list({ conversationId })).items.filter(
            (m) => m.author.kind === 'user',
          ),
        ).toHaveLength(1);
        await t.client.messages.delete({ messageId });
        expect(owners(t, file.blobId)).toEqual([]);
        await expect(t.client.blobs.url({ blobId: file.blobId })).rejects.toMatchObject({
          code: 'blob.forbidden',
        });
      },
    );

    it('L14 §5.5 plays granted audio with private peaks bound to the matching receipt', async () => {
      const t = await desktop();
      const { conversationId } = await t.chat();
      await t.load([answer]);
      const wav = join(t.home, 'field.wav');
      const mic = join(t.home, 'voice.webm');
      writeFileSync(wav, pcm(2));
      writeFileSync(mic, webm());
      const grants = [await t.grant(wav), await t.grant(mic)];
      const { value: files } = await t.client.uploads.fromPaths({ grants });
      const waveform = Array<number>(64).fill(0.25);
      const {
        value: { messageId, runId },
      } = await t.client.sessions.send({
        conversationId,
        delivery: 'queue',
        text: '',
        uploadIds: files.map((f) => f.uploadId),
        waveforms: [{ uploadId: files[1]!.uploadId, waveform }],
      });
      await t.waitForRun(runId);
      const user = (await t.client.messages.list({ conversationId })).items.find(
        (m) => m.id === messageId,
      );
      expect(user?.blocks.filter((b) => b.type === 'audio')).toMatchObject([
        {
          blobId: files[0]?.blobId,
          durationSeconds: 2,
          waveform: [0.5, ...Array<number>(62).fill(0), 0.25],
        },
        { blobId: files[1]?.blobId, durationSeconds: 1, waveform },
      ]);
      expect(user?.attachments?.map((f) => f.flags)).toEqual([{}, {}]);
    });

    it('keeps one recording owner per message through fork, deletion, restart and projection rebuild', async () => {
      const t = await desktop();
      const { conversationId } = await t.chat();
      await t.load([answer]);
      const bytes = pcm(2);
      const waveform = [0.5, ...Array<number>(62).fill(0), 0.25];
      const { uploadId, blobId } = await upload(t.client, 'memo.wav', bytes, waveform);
      const { runId, messageId } = await send(t, conversationId, uploadId);
      await t.waitForRun(runId);
      expect(JSON.stringify((await t.calls())[0]?.['prompt'])).toContain('[audio memo.wav, 2s]');
      const source = await t.client.messages.list({ conversationId });
      const user = source.items.find((m) => m.id === messageId);
      expect(user?.blocks.filter((b) => b.type === 'audio')).toMatchObject([
        { type: 'audio', blobId, durationSeconds: 2, waveform },
      ]);
      expect(user?.attachments).toMatchObject([{ blobId, durationMs: 2000, flags: {} }]);
      const fork = (await t.client.conversations.fork({ fromMessageId: messageId })).value;
      const copied = async () =>
        (await t.client.messages.list({ conversationId: fork.id })).items.find(
          (m) => m.author.kind === 'user',
        );
      const copy = await copied();
      expect(copy).toMatchObject({ blocks: user?.blocks, attachments: user?.attachments });
      expect(copy!.id).not.toBe(messageId);
      expect(owners(t, blobId)).toEqual([messageId, copy!.id].sort().map(ownedBy));
      await t.client.messages.delete({ messageId });
      await t.restart();
      await t.client.sessions.rebuildProjection({});
      expect(await copied()).toEqual(copy);
      expect(owners(t, blobId)).toEqual([ownedBy(copy!.id)]);
      const part = { blobId, offset: 10, length: bytes.length };
      const read = await t.client.blobs.read(part);
      expect(read.totalBytes).toBe(bytes.length);
      expect(Buffer.from(read.bytes, 'base64').equals(bytes.subarray(10))).toBe(true);
      await t.client.messages.delete({ messageId: copy!.id });
      expect(owners(t, blobId)).toEqual([]);
      await expect(t.client.blobs.read(part)).rejects.toMatchObject({ code: 'blob.forbidden' });
    });

    it('L14 AC 5: a file grant belongs to one desktop window and can be consumed once', async () => {
      const t = await desktop();
      const path = join(t.home, 'field-report.txt');
      const bytes = Buffer.from('Owner-bound grant payload');
      writeFileSync(path, bytes);
      const grant = await t.grant(path);
      const grants = [grant];
      const error = { code: 'upload.grant_invalid' };
      await expect(t.other.uploads.fromPaths({ grants })).rejects.toMatchObject(error);
      const [file] = (await t.client.uploads.fromPaths({ grants })).value;
      expect(file).toMatchObject({ name: 'field-report.txt', blobId: 'blb_' + digest(bytes) });
      await expect(t.client.uploads.fromPaths({ grants })).rejects.toMatchObject(error);
      await expect(
        t.client.uploads.fromPaths({ grants: ['z'.repeat(grant.length)] }),
      ).rejects.toMatchObject(error);
      const part = await t.client.blobs.read({
        blobId: file!.blobId,
        offset: 0,
        length: bytes.length,
      });
      expect(part.bytes).toBe(bytes.toString('base64'));
    });
  },
);
