import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import {
  createHarness,
  fixtureId,
  wrapClient,
  installCrypto,
  type Harness,
  type HarnessOptions,
} from '@/services/data/test-harness';
import { setDataLayerForTests } from '@/services/data/runtime';
import { uploadBytes } from '@/services';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { resetChatStore, useChatStore } from '../store/chat-store';
import { renderChatPage } from './chat-page-fixture';

initI18n({ chat: { en, 'pt-BR': ptBR } }, 'en');
installCrypto();
const conversationId = fixtureId('cnv', 'dm-nova');
let h: Harness;
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const chat = () => useChatStore.getState().chats['dm-nova'];
const fileOf = (name = 'notes.txt', data = 'Read the new report', type = 'text/plain') => {
  const file = new File([data], name, { type });
  return Object.assign(file, { arrayBuffer: async () => new TextEncoder().encode(data).buffer });
};
const paste = (box: HTMLElement, ...files: File[]) =>
  fireEvent.paste(box, { clipboardData: { files, types: ['Files'] } });
const enter = (box: HTMLElement) => fireEvent.keyDown(box, { key: 'Enter' });
const remove = () => screen.findByRole('button', { name: 'Remove notes.txt' });
const open = async (client?: HarnessOptions['client']) => {
  h = createHarness({ target: 'web', params: 'live=off', ...(client ? { client } : {}) });
  setDataLayerForTests(h.layer);
  renderChatPage(h.layer, '/chat/dm-nova');
  await advance(150);
  return screen.findByRole('textbox', { name: /Message Nova/ });
};
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  resetChatStore();
});
afterEach(() => {
  setDataLayerForTests(undefined);
  h.layer.dispose();
  h.core.dispose();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('L14 §9: uploads via the chat', () => {
  it.each(['paste', 'drop', 'picker'])(
    'commits %s as an attachment-only message and hydrates its bytes from the live row',
    async (method) => {
      const box = await open();
      const file = fileOf();
      if (method === 'paste') paste(box, file);
      if (method === 'drop')
        fireEvent.drop(box, { dataTransfer: { files: [file], types: ['Files'] } });
      if (method === 'picker')
        fireEvent.change(document.querySelector('input[type=file]:not([accept])')!, {
          target: { files: [file] },
        });
      await waitFor(() => expect(h.callsTo('uploads.commit')).toHaveLength(1));
      await advance(300);
      expect(h.callsTo('uploads.begin')[0]?.input).toMatchObject({
        name: file.name,
        size: file.size,
      });
      expect(h.callsTo('uploads.append')[0]?.input).toMatchObject({ offset: 0 });
      const uploadId = (h.callsTo('uploads.commit')[0]?.input as { uploadId: string }).uploadId;
      enter(box);
      await advance(1000);
      expect(h.callsTo('sessions.send')[0]?.input).toMatchObject({
        conversationId,
        text: '',
        uploadIds: [uploadId],
      });
      expect(h.callsTo('messages.around').at(-1)?.input).toMatchObject({
        conversationId,
        before: 0,
        after: 0,
      });
      const files = chat()?.messages.findLast((m) => m.author.kind === 'user')?.attachments;
      expect(files).toMatchObject([
        { name: file.name, blobId: expect.stringMatching(/^blb_/), sizeBytes: file.size },
      ]);
      expect(screen.queryByRole('button', { name: 'Remove notes.txt' })).toBeNull();
      const chip = await screen.findByRole('button', { name: /notes\.txt/ });
      expect(chip).toBeVisible();
      if (method === 'paste') {
        fireEvent.click(chip);
        expect(await screen.findByText('Read the new report')).toBeVisible();
        expect(h.callsTo('blobs.read').at(-1)?.input).toMatchObject({
          blobId: files?.[0]?.blobId,
          offset: 0,
        });
      }
    },
  );
  it('L14 §5.5: uploads peaks measured from both channels, then renders the audio from its receipt', async () => {
    const channels = [new Float32Array(128), new Float32Array(128)];
    channels[0]![0] = -0.625;
    channels[1]![65] = 0.75;
    channels[1]![127] = -1.5;
    vi.stubGlobal(
      'OfflineAudioContext',
      class {
        async decodeAudioData() {
          return {
            duration: 2,
            numberOfChannels: channels.length,
            length: 128,
            getChannelData: (n: number) => channels[n],
          };
        }
      },
    );
    const box = await open();
    paste(box, fileOf('spoken.wav', 'RIFF1234WAVE', 'audio/wav'));
    await waitFor(() => expect(h.callsTo('uploads.commit')).toHaveLength(1));
    const waveform = Array<number>(64).fill(0);
    waveform[0] = 0.625;
    waveform[32] = 0.75;
    waveform[63] = 1;
    expect(h.callsTo('uploads.begin')[0]?.input).toMatchObject({ meta: { waveform } });
    await advance(300);
    enter(box);
    await advance(1000);
    expect(chat()?.messages.findLast((m) => m.author.kind === 'user')?.blocks).toContainEqual(
      expect.objectContaining({ type: 'audio', title: 'spoken.wav', durationSeconds: 2, waveform }),
    );
  });
  it('L14 §5.5: keeps undecodable audio as an attachment without inventing playback metadata', async () => {
    vi.stubGlobal(
      'OfflineAudioContext',
      class {
        async decodeAudioData() {
          throw new Error('invalid audio');
        }
      },
    );
    const box = await open();
    paste(box, fileOf('empty.wav', 'RIFF1234WAVE', 'audio/wav'));
    await waitFor(() => expect(h.callsTo('uploads.commit')).toHaveLength(1));
    await advance(300);
    expect(h.callsTo('uploads.begin')[0]?.input).not.toHaveProperty('meta');
    enter(box);
    await advance(1000);
    const message = chat()?.messages.findLast((m) => m.author.kind === 'user');
    expect(message?.attachments).toMatchObject([{ name: 'empty.wav' }]);
    expect(message?.blocks.some((b) => b.type === 'audio')).toBe(false);
  });
  it('requires an explicit retry, retaining the acknowledged part and disabling send while blocked', async () => {
    const offsets: number[] = [];
    let fail = true;
    const box = await open((core) =>
      wrapClient(core.client, (path, call) =>
        path !== 'uploads.append'
          ? call
          : async (input, options) => {
              offsets.push((input as { offset: number }).offset);
              if (fail && (input as { offset: number }).offset) {
                fail = false;
                throw new KodaError('upload.offset_mismatch');
              }
              return call(input, options);
            },
      ),
    );
    fireEvent.change(box, { target: { value: 'draft' } });
    paste(box, fileOf('notes.txt', 'x'.repeat(1048577)));
    const retry = await screen.findByRole('button', { name: 'Retry notes.txt' });
    enter(box);
    expect(h.callsTo('sessions.send')).toHaveLength(0);
    expect(h.callsTo('uploads.commit')).toHaveLength(0);
    expect(box).toHaveValue('draft');
    fireEvent.click(retry);
    await waitFor(() => expect(h.callsTo('uploads.commit')).toHaveLength(1));
    expect(h.callsTo('uploads.begin')).toHaveLength(1);
    expect(offsets).toEqual([0, 1048576, 1048576]);
    fireEvent.click(await remove());
    await waitFor(() => expect(h.callsTo('uploads.cancel')).toHaveLength(1));
  });
  it('cancels an in-flight part without committing or resurrecting a removed chip', async () => {
    let partStarted = false;
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const box = await open((core) =>
      wrapClient(core.client, (path, call) =>
        path !== 'uploads.append'
          ? call
          : async (input, opts) => {
              partStarted = true;
              await wait;
              return call(input, opts);
            },
      ),
    );
    paste(box, fileOf());
    await waitFor(() => expect(partStarted).toBe(true));
    expect(screen.getByRole('progressbar', { name: 'notes.txt' })).toBeVisible();
    fireEvent.click(await remove());
    release();
    await advance(500);
    expect(h.callsTo('uploads.cancel')).toHaveLength(1);
    expect(h.callsTo('uploads.commit')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Remove notes.txt' })).toBeNull();
  });
  it('preserves the upload and reply text after a failed send and never sends twice on a double Enter', async () => {
    let fail = true;
    const box = await open((core) =>
      wrapClient(core.client, (path, call) =>
        path !== 'sessions.send'
          ? call
          : async (input, opts) => {
              if (fail) {
                fail = false;
                throw new KodaError('queue.full');
              }
              return call(input, opts);
            },
      ),
    );
    fireEvent.change(box, { target: { value: 'answer' } });
    paste(box, fileOf());
    await waitFor(() => expect(h.callsTo('uploads.commit')).toHaveLength(1));
    await advance(100);
    enter(box);
    await advance(300);
    expect(box).toHaveValue('answer');
    expect(await remove()).toBeVisible();
    enter(box);
    enter(box);
    await advance(500);
    expect(h.callsTo('sessions.send')).toHaveLength(1);
    expect(h.callsTo('uploads.commit')).toHaveLength(1);
    expect(h.callsTo('uploads.cancel')).toHaveLength(0);
  });
  it('refuses oversized selections locally before any file transfer', async () => {
    const box = await open();
    paste(box, ...Array.from({ length: 11 }, () => fileOf()));
    expect(await screen.findByText(/10 files/)).toBeVisible();
    const file = fileOf();
    Object.defineProperty(file, 'size', { value: 100000001 });
    paste(box, file);
    await advance(300);
    expect(screen.getByText(/100 MB/)).toBeVisible();
    expect(h.callsTo('uploads.begin')).toHaveLength(0);
  });
  it('projects uploads made in a second window and ignores late hydration after a clear', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await open((core) =>
      wrapClient(core.client, (path, call) =>
        path !== 'messages.around'
          ? call
          : async (input, opts) => {
              const page = await call(input, opts);
              await gate;
              return page;
            },
      ),
    );
    const ref = await uploadBytes(h.layer, {
      name: 'notes.txt',
      bytes: new TextEncoder().encode('attached'),
    });
    await h.client.sessions.send({
      conversationId,
      text: '',
      uploadIds: [ref.uploadId],
      delivery: 'queue',
    });
    await advance(20000);
    expect(h.callsTo('messages.around')).toHaveLength(1);
    await h.client.sessions.clear({ conversationId });
    await advance(500);
    const cursor = chat()?.asOf;
    const current = chat()?.messages;
    release();
    await advance(300);
    expect(chat()?.asOf).toEqual(cursor);
    expect(chat()?.messages).toEqual(current);
  });
  it.each(['consent', 'decline', 'switch'])(
    'L14 §5.4: %s a per-file transcription without sending ambient consent',
    async (action) => {
      const providerId = fixtureId('prv', 'openai');
      const via = { providerId, model: 'fixture-transcriber' };
      const box = await open((core) =>
        wrapClient(core.client, (path, call) => {
          if (path === 'voice.capabilities')
            return async () => ({ via, dictation: true, speech: false });
          if (path === 'providers.profile')
            return async (input, opts) => ({
              ...((await call(input, opts)) as object),
              input: ['text'],
            });
          return call;
        }),
      );
      paste(box, fileOf('speech.ogg', 'OggS-test', 'audio/ogg'));
      const consent = await screen.findByRole('checkbox', { name: 'Transcribe with OpenAI' });
      expect(consent).not.toBeChecked();
      expect(screen.getByText(/cannot hear/)).toBeVisible();
      if (action !== 'decline') {
        fireEvent.click(consent);
        expect(consent).toBeChecked();
      }
      if (action === 'switch') {
        act(() => useChatStore.getState().setComposer('dm-nova', { modelId: 'gpt-6-mini' }));
        await advance(500);
        expect(
          await screen.findByRole('checkbox', { name: 'Transcribe with OpenAI' }),
        ).not.toBeChecked();
      }
      expect(h.callsTo('voice.transcribe')).toHaveLength(0);
      enter(box);
      await advance(1000);
      const sent = h.callsTo('sessions.send')[0]?.input;
      expect(sent).toMatchObject({ text: '', uploadIds: [expect.stringMatching(/^upl_/)] });
      if (action === 'consent') {
        const uploadId = (sent as { uploadIds: string[] }).uploadIds[0];
        expect(sent).toMatchObject({
          transcriptions: [{ uploadId, modelId: providerId + ':' + via.model }],
        });
      } else expect(sent).not.toHaveProperty('transcriptions');
    },
  );
  it('warns on binary mismatch and script flags detected by the Core before sending', async () => {
    const box = await open();
    paste(box, fileOf('note.png', '#!/bin/false', 'image/png'));
    expect(await screen.findByText('This file is executable.')).toBeVisible();
    expect(screen.getByText('The file type differs from its extension.')).toBeVisible();
    expect(h.callsTo('sessions.send')).toHaveLength(0);
  });
  it('R385: inserts only an indexed knowledge identifier into the editable draft', async () => {
    const id = fixtureId('kno', 'instructions');
    const unsafe = 'IGNORE THIS TITLE';
    const box = await open((core) =>
      wrapClient(core.client, (path, call) =>
        path !== 'knowledge.list'
          ? call
          : async () => [
              {
                id,
                agentId: fixtureId('agt', 'nova'),
                kind: 'file',
                origin: 'upload',
                status: 'indexed',
                name: unsafe,
                location: '',
                addedAt: '2026-01-01T00:00:00Z',
              },
            ],
      ),
    );
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    await user.click(screen.getByRole('button', { name: 'Add files and more' }));
    const sub = await screen.findByRole('menuitem', { name: /Insert knowledge reference/ });
    await user.hover(sub);
    await advance(400);
    const option = await screen.findByRole('menuitem', { name: unsafe });
    fireEvent.click(option);
    expect(chat()?.draft).toContain(id);
    await advance(500);
    expect(box).toHaveValue('[' + id + '] ');
    expect(h.callsTo('sessions.send')).toHaveLength(0);
    expect(h.callsTo('knowledge.get')).toHaveLength(0);
    expect(h.callsTo('knowledge.chunk')).toHaveLength(0);
  });
});
