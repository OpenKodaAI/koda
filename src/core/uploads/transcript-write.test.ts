import { it, expect, vi } from 'vitest';
import { migratedTestDb, seedSession } from '../db/testing';
import type { WriteTx } from '../db';
import { createUploads } from './create';
import { desktop, testUpload } from './test-upload';
import { accessible, addMessage, fakeVoice } from './test-message';
import { pcm } from './media-fixtures';

it('L14 AC 36 projects a fresh transcript exactly once in the matching derivative transaction', async () => {
  const t = migratedTestDb();
  const u = testUpload(t);
  const f = fakeVoice(u, t.logger);
  const m = seedSession(t.db, t.ids);
  const messageId = addMessage(u, m);
  const committed: unknown[] = [];
  const appendTranscript = vi.fn(
    (tx: WriteTx, id: string, ord: number, source: string, text: string, blockIndex?: number) => {
      const ref = tx.conn
        .prepare("SELECT 1 FROM blob_derivatives WHERE source_blob_id=? AND kind='transcript'")
        .get(source);
      expect(ref).toBeTruthy();
      tx.afterCommit(() => committed.push({ id, ord, source, text, blockIndex }));
    },
  );
  const deps = {
    ...u.deps,
    visibility: accessible,
    provider: f.provider,
    dictation: f.dictation,
    truncate: (text: string) => ({ text, truncated: false }),
    appendAudio() {},
    appendTranscript,
    settings: {
      profile: async () => {
        throw new Error();
      },
      changed() {},
    },
    untrusted: (text: string) => text,
  };
  const core = createUploads(deps);
  try {
    await core.recover();
    const meta = { waveform: Array<number>(64).fill(0.5) };
    const first = await u.put(pcm(), 'first.wav', desktop, meta);
    const second = await u.put(pcm(), 'second.wav', desktop, meta);
    const runId = t.ids.next('run');
    f.paths.transcription = f.remote;
    t.db.write((tx) =>
      core.attachments.attach(
        tx,
        desktop.principal,
        messageId,
        [first, second],
        new Map([[1, f.remote]]),
        runId,
      ),
    );
    const audio = core.attachments.audio(messageId);
    expect(audio).toHaveLength(2);
    const blocks = [
      { type: 'text', markdown: 'Note' },
      ...audio,
      { ...audio[0], title: 'Generated speech' },
    ];
    t.db.conn
      .prepare('UPDATE messages SET blocks=? WHERE id=?')
      .run(JSON.stringify(blocks), messageId);
    const get = () =>
      core.attachments.parts(messageId, { input: ['text'] }, undefined, {
        modelId: f.local,
        runId,
      });
    await Promise.all([get(), get()]);
    expect(appendTranscript).toHaveBeenCalledTimes(1);
    expect
      .soft(committed)
      .toEqual([
        { id: messageId, ord: 1, source: second.blobId, text: 'Transcribed words', blockIndex: 2 },
      ]);
    expect(f.calls).toHaveLength(1);
    await core.reconcile();
    // The recording owns its attachment ref. Only generated speech needs an audio_block ref.
    expect(
      t.db.conn
        .prepare("SELECT owner_id FROM blob_refs WHERE owner_kind='audio_block'")
        .pluck()
        .all(),
    ).toEqual([messageId + ':3']);
    await get();
    expect(appendTranscript).toHaveBeenCalledTimes(1);
  } finally {
    await core.close();
    f.close();
    await u.close();
    t.close();
  }
});
