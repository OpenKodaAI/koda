import { writeFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import sharp from 'sharp';
import { describe, it, expect, onTestFinished } from 'vitest';
import { LEGS } from './transport';
import { drivenAgent, SEED_RUN } from './seed';
import { upload } from './m4-file';

for (const leg of LEGS) {
  describe.skipIf(!leg.enabled)(`File ownership over ${leg.name}`, () => {
    async function team() {
      const b = await leg.factory('team');
      onTestFinished(() => b.close());
      return b;
    }
    it('L14 rejects invalid offsets, reads bounded bytes and binds the avatar', async () => {
      const { client } = await team();
      const { uploads, blobs, profile, voice } = client;
      const {
        value: { uploadId },
      } = await uploads.begin({ name: 'cancel.txt', size: 1 });
      await expect(uploads.append({ uploadId, offset: 1, bytes: 'YQ==' })).rejects.toMatchObject({
        code: 'upload.offset_mismatch',
      });
      expect((await uploads.append({ uploadId, offset: 0, bytes: 'YQ==' })).value.received).toBe(1);
      await uploads.cancel({ uploadId });
      const bytes = Buffer.from('Blue lighthouse');
      const ref = await upload(client, 'shore.txt', bytes);
      const { blobId } = ref;
      expect((await blobs.url({ blobId })).url).toContain(blobId);
      expect(await blobs.read({ blobId, offset: 5, length: 5 })).toMatchObject({
        bytes: bytes.subarray(5, 10).toString('base64'),
        totalBytes: bytes.length,
      });
      expect(await voice.capabilities({})).toMatchObject({ dictation: false, speech: false });
      await expect(voice.transcribe({ upload: ref })).rejects.toMatchObject({
        code: 'voice.unavailable',
      });
      await expect(voice.speak({ messageId: 'msg_' + SEED_RUN })).rejects.toMatchObject({
        code: 'blob.forbidden',
      });
      const image = await sharp({
        create: { width: 40, height: 40, channels: 3, background: '#003388' },
      })
        .png()
        .toBuffer();
      const picture = await upload(client, 'portrait.png', image);
      const avatar = (await profile.setAvatar({ uploadId: picture.uploadId })).value.avatarUrl;
      expect(avatar).toMatch(/^koda-blob:/);
      expect((await profile.get({})).avatarUrl).toBe(avatar);
    }, 30000);

    it('L14 tracks immutable page versions, isolated frames, download, rename and trash undo', async () => {
      const { client, files, home } = await team();
      const {
        id: agentId,
        storage: { outputDir },
      } = await drivenAgent(client);
      const a = client.artifacts;
      const path = join(outputDir, 'workshop.html');
      const put = async (title: string) => {
        const bytes = Buffer.from(
          '<!doctype html><html><body><h1>' + title + '</h1></body></html>',
        );
        if (files) return files.output(agentId, path, bytes);
        if (!home) throw new Error('No isolated home');
        const rel = relative(await realpath(home), await realpath(outputDir));
        if (isAbsolute(rel) || rel.startsWith('..') || !rel)
          throw new Error('Output must be under the temporary home');
        await writeFile(path, bytes);
      };
      await put('Morning');
      const {
        value: { id, currentVersion: version },
      } = await a.track({ agentId, path });
      expect((await a.list({ agentId })).items.map((r) => r.id)).toContain(id);
      // No run made this file, so it is none of a conversation (L14 AC 38).
      const [chat] = (await client.conversations.list({})).items;
      if (!chat) throw new Error('The team has no conversation');
      expect(await a.ofConversation({ conversationId: chat.id })).toEqual({ items: [], total: 0 });
      expect((await a.get({ id })).type).toBe('page');
      await a.content({ id, purpose: 'viewer' });
      expect((await a.frameUrl({ id })).url).toMatch(/^koda-artifact:/);
      expect(
        (await client.frames.register({ kind: 'artifact', artifactVersionId: { id, version } }))
          .value.url,
      ).toMatch(/^koda-frame:/);
      const download = (await a.download({ id })).value;
      if (leg.name === 'real') {
        expect(download).toMatchObject({
          name: 'workshop.html',
          blobId: expect.stringMatching(/^blb_/),
        });
        await expect(a.open({ id })).rejects.toMatchObject({ code: 'rpc.forbidden' });
        await expect(a.reveal({ id })).rejects.toMatchObject({ code: 'rpc.forbidden' });
      } else {
        await a.open({ id });
        await a.reveal({ id });
      }
      await put('Evening');
      await a.rescan({ agentId });
      expect((await a.get({ id })).currentVersion).toBeGreaterThan(version);
      expect((await a.restoreVersion({ id, version })).value.state).toBe('present');
      const title = 'Orchardbrief.html';
      expect((await a.rename({ id, title })).value.title).toBe(title);
      const find = async () =>
        (await client.search.query({ q: 'Orchardbrief', scope: 'artifacts' })).groups
          .flatMap((g) => g.items)
          .map((x) => x.entityId);
      await expect.poll(find).toContain(id);
      await a.delete({ ids: [id] });
      await expect.poll(find).not.toContain(id);
      expect((await a.restore({ ids: [id] })).value).toMatchObject([{ id, state: 'present' }]);
      await expect.poll(find).toContain(id);
    }, 45000);
    it('L11 records local model and OCR consent without reaching an external service', async () => {
      const {
        client: { memory, knowledge },
      } = await team();
      expect((await memory.setEmbeddingModel({ kind: 'none' })).value).toBeNull();
      expect((await memory.embeddingStatus({})).mode).toBe('text-only');
      await expect(memory.resumeEmbedding({ confirmEstimate: true })).rejects.toMatchObject({
        code: 'embedding.nothing_paused',
      });
      expect((await memory.acceptModelDownload({})).value.kind).toBe('local');
      expect((await knowledge.acceptOcrDownload({})).value.ok).toBe(true);
    }, 30000);
    it('L14 §5.5.1, §5.5.2: sets dictation up at the computer, and says what its model and microphone are', async () => {
      const {
        client: { voice, settings },
      } = await team();
      expect(await voice.setup({})).toMatchObject({
        with: 'auto',
        language: 'auto',
        route: null,
        models: [],
        speech: null,
        local: { state: 'absent', received: 0, host: 'huggingface.co' },
      });
      expect((await voice.downloadModel({})).value).toEqual({ ok: true });
      expect((await voice.setup({})).local.state).not.toBe('ready');
      expect((await voice.removeModel({})).value).toEqual({ ok: true });
      expect((await voice.setup({})).local).toMatchObject({ state: 'absent', received: 0 });
      await settings.set({ key: 'voice.dictationWith', value: 'local' });
      await settings.set({ key: 'voice.dictationLanguage', value: 'pt' });
      expect(await voice.setup({})).toMatchObject({ with: 'local', language: 'pt', route: null });
      // Neither leg has the desktop whose system would answer.
      expect(await voice.microphone({})).toEqual({ state: 'unsupported' });
      expect((await voice.allowMicrophone({ action: 'ask' })).value).toEqual({
        state: 'unsupported',
        openedSettings: false,
      });
    }, 30000);
  });
}
