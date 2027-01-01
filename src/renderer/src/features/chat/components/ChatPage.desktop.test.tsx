import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import type * as TargetModule from '@/services/target';
import { Toaster } from '@/design-system/primitives';
import { setDataLayerForTests } from '@/services/data/runtime';
import {
  createHarness,
  offerFile,
  installCrypto,
  fixtureId,
  wrapClient,
  type Harness,
  type HarnessOptions,
} from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { resetChatStore } from '../store/chat-store';
import { selectNativeChat } from '../store/chat-fixtures';
import { renderChatPage } from './chat-page-fixture';

/** Desktop coverage uses only commands supplied by the Core. */
vi.mock('@/services/target', async (original) => ({
  ...(await original<typeof TargetModule>()),
  KODA_TARGET: 'desktop',
}));
vi.mock('@/services/demo', () => ({ ON_MOCK_CORE: false }));

initI18n({ chat: { en, 'pt-BR': ptBR } }, 'en');

installCrypto();
let harness: Harness;
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const id = fixtureId('cnv', 'dm-nova');

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  resetChatStore();
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete window.koda;
  setDataLayerForTests(undefined);
  vi.useRealTimers();
});

function audioBarrier() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

const offerAudio = async () => {
  const box = await screen.findByRole('textbox', { name: /Message/ });
  offerFile(harness, { name: 'memo.mp3', bytes: new Uint8Array([73, 68, 51, 1]) });
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Add files and more' }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(await screen.findByRole('menuitem', { name: /Upload file/ }));
  return box;
};

async function open(client?: HarnessOptions['client'], native = false) {
  harness = createHarness({ target: 'desktop', params: 'live=off', ...(client ? { client } : {}) });
  if (native) await selectNativeChat(harness, id);
  setDataLayerForTests(harness.layer);
  renderChatPage(harness.layer, '/chat/' + id);
  await advance(300);
}

describe('the chat on the desktop build (AGENTS.md rule 12)', () => {
  it('opens a conversation by its Core id with no fixture data behind it', async () => {
    await open();
    expect(await screen.findByRole('textbox', { name: /Message/ })).toBeInTheDocument();
    expect(screen.queryByText('Conversation not found')).toBeNull();
  });

  it('L07 §9: shows the Core meter on desktop', async () => {
    await open(undefined, true);
    expect(await screen.findByRole('button', { name: /of context used/ })).toBeVisible();
    expect(harness.callsTo('context.usage')[0]?.input).toEqual({ conversationId: id });
  });

  it('shows no invented context meter on an older Core', async () => {
    await open((core) =>
      wrapClient(core.client, (path, call) =>
        path === 'context.usage' ? () => Promise.reject(new KodaError('rpc.not_found')) : call,
      ),
    );
    await screen.findByRole('textbox', { name: /Message/ });
    expect(screen.queryByRole('button', { name: /of context used/ })).toBeNull();
  });

  it('L14 §9: attaches through one-shot native grants without reading a renderer path', async () => {
    await open();
    await screen.findByRole('textbox', { name: /Message/ });
    expect(
      screen.getByRole('link', { name: 'Connect a model that can transcribe speech' }),
    ).toBeVisible();
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Add files and more' }), {
      button: 0,
      ctrlKey: false,
    });
    const upload = await screen.findByRole('menuitem', { name: /Upload file/ });
    expect(upload).not.toHaveAttribute('aria-disabled', 'true');
    offerFile(harness, { name: 'desktop.txt', bytes: new TextEncoder().encode('from picker') });
    fireEvent.click(upload);
    await advance(500);
    expect(await screen.findByRole('button', { name: 'Remove desktop.txt' })).toBeVisible();
    expect(harness.callsTo('app.pickGrants').at(-1)?.input).toMatchObject({
      kind: 'file',
      multiple: true,
    });
    expect(harness.callsTo('uploads.fromPaths').at(-1)?.input).toMatchObject({
      grants: [expect.stringMatching(/^[A-Za-z0-9_-]{22}$/)],
    });
    expect(harness.callsTo('uploads.begin')).toHaveLength(0);
  });
  it.each(['decoded', 'unsupported'] as const)(
    'L14 §5.5: checks a desktop audio grant (%s) locally and only sends measured data',
    async (support) => {
      vi.stubGlobal(
        'OfflineAudioContext',
        class {
          async decodeAudioData() {
            if (support === 'unsupported') throw new Error('codec');
            return {
              duration: 2,
              numberOfChannels: 1,
              length: 64,
              getChannelData: () => new Float32Array(64).fill(-0.5),
            };
          }
        },
      );
      const grant = audioBarrier();
      await open((core) =>
        wrapClient(core.client, (path, call) =>
          path !== 'uploads.fromPaths'
            ? call
            : async (input, opts) => {
                await grant.promise;
                return call(input, opts);
              },
        ),
      );
      const box = await offerAudio();
      expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
      await act(async () => grant.release());
      await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
      expect(harness.callsTo('blobs.read')).toHaveLength(1);
      expect(harness.callsTo('uploads.begin')).toHaveLength(0);
      fireEvent.keyDown(box, { key: 'Enter' });
      await waitFor(() => expect(harness.callsTo('sessions.send')).toHaveLength(1));
      const sent = harness.callsTo('sessions.send')[0]?.input;
      expect(sent).toMatchObject({ uploadIds: [expect.stringMatching(/^upl_/)] });
      if (support === 'decoded') {
        const { uploadIds } = sent as { uploadIds: string[] };
        expect(sent).toMatchObject({
          waveforms: [{ uploadId: uploadIds[0], waveform: Array<number>(64).fill(0.5) }],
        });
      } else expect(sent).not.toHaveProperty('waveforms');
      expect(harness.callsTo('voice.transcribe')).toHaveLength(0);
    },
  );

  it('L14 §5.5: discards an audio grant while the blob read is still pending', async () => {
    const barrier = audioBarrier();
    await open((core) =>
      wrapClient(core.client, (path, call) =>
        path !== 'blobs.read'
          ? call
          : async (input, opts) => {
              const response = await call(input, opts);
              await barrier.promise;
              return response;
            },
      ),
    );
    const box = await offerAudio();
    await waitFor(() => expect(harness.callsTo('blobs.read')).toHaveLength(1));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove memo.mp3' }));
    barrier.release();
    await waitFor(() => expect(harness.callsTo('uploads.cancel')).toHaveLength(1));
    fireEvent.change(box, { target: { value: 'Only this' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() =>
      expect(harness.callsTo('sessions.send')[0]?.input).toMatchObject({ uploadIds: [] }),
    );
    expect(harness.callsTo('sessions.send')[0]?.input).not.toHaveProperty('waveforms');
  });
  it('L14 §9: requests drop grants synchronously, releases a cancelled file and never falls back to bytes', async () => {
    await open();
    const box = await screen.findByRole('textbox', { name: /Message/ });
    const file = new File(['native'], 'dropped.txt');
    offerFile(harness, { name: file.name, bytes: new TextEncoder().encode('native') });
    const {
      value: { grants },
    } = await harness.client.app.pickGrants({ kind: 'file' });
    const drop = vi
      .fn()
      .mockResolvedValueOnce(grants)
      .mockRejectedValueOnce(new Error('untrusted'));
    vi.stubGlobal('koda', { grantDroppedFiles: drop });
    const event = { dataTransfer: { files: [file], types: ['Files'] } };
    fireEvent.drop(box, event);
    expect(drop).toHaveBeenCalledWith([file]);
    await advance(500);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove dropped.txt' }));
    await advance(300);
    expect(harness.callsTo('uploads.cancel')).toHaveLength(1);
    fireEvent.drop(box, event);
    await advance(500);
    expect(drop).toHaveBeenCalledTimes(2);
    expect(harness.callsTo('uploads.fromPaths')).toHaveLength(1);
    expect(harness.callsTo('uploads.begin')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Remove dropped.txt' })).toBeNull();
  });

  it('a Core that serves no messages.list shows "Coming soon"', async () => {
    await open((core) =>
      wrapClient(core.client, (path, call) =>
        path === 'messages.list' ? () => Promise.reject(new KodaError('rpc.not_found')) : call,
      ),
    );
    expect(await screen.findByText('Coming soon')).toBeInTheDocument();
    expect(screen.queryByText('Conversation not found')).toBeNull();
  });
});

async function rewindDialog() {
  const user = userEvent.setup({
    advanceTimers: (ms) => vi.advanceTimersByTime(ms),
    pointerEventsCheck: 0,
  });
  await harness.client.sessions.send({
    conversationId: id,
    text: 'fixture:textReply',
    uploadIds: [],
    delivery: 'queue',
  });
  await advance(20_000);
  const sent = (await screen.findByText('fixture:textReply')).closest('[data-message-id]');
  if (!(sent instanceof HTMLElement)) throw new Error('No rewind target');
  await user.click(within(sent).getByRole('button', { name: 'More' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Rewind to here' }));
  const dialog = within(await screen.findByRole('dialog'));
  const restore = dialog.getByRole('checkbox', { name: 'Restore files' });
  expect(restore).not.toBeChecked();
  expect(dialog.getByText(/shell commands/)).toBeVisible();
  await user.click(restore);
  expect(harness.callsTo('sessions.rewind')).toHaveLength(0);
  return dialog;
}

describe('L06 AC 21 and 22: restore confirmation on the desktop', { timeout: 60_000 }, () => {
  it('requests a new confirmation each time the reviewed files change', async () => {
    const first = '1'.repeat(64);
    const second = '2'.repeat(64);
    const reviews = [first, second];
    const calls: unknown[] = [];
    await open((core) =>
      wrapClient(core.client, (path, call) => {
        if (path !== 'sessions.rewind') return call;
        return async (input, options) => {
          calls.push(input);
          const digest = reviews.shift();
          if (!digest) {
            const done = (await call({ ...(input as object), files: 'keep' }, options)) as {
              value: object;
            };
            const skippedPaths = ['a', 'b', 'c', 'd', 'e', 'f'].map((name) => `media/${name}.mov`);
            return { ...done, value: { ...done.value, skippedPaths } };
          }
          throw new KodaError('rewind.conflict', {
            params: { paths: 'notes.txt', count: 21, shown: 1, digest },
          });
        };
      }),
    );
    const dialog = await rewindDialog();
    fireEvent.click(dialog.getByRole('button', { name: 'Restore files and rewind' }));
    await advance(500);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ files: 'restore' });
    expect(calls[0]).not.toHaveProperty('force');
    expect(calls[0]).not.toHaveProperty('expectedConflictDigest');
    expect(dialog.getByText('notes.txt')).toBeVisible();
    expect(dialog.getByText(/Showing 1 of 21/)).toBeVisible();
    for (const digest of [first, second]) {
      const force = dialog.getByRole('button', { name: 'Overwrite and rewind' });
      expect(force).toBeDisabled();
      fireEvent.click(dialog.getByRole('checkbox', { name: /Overwrite all 21/ }));
      fireEvent.click(force);
      await advance(500);
      expect(calls.at(-1)).toMatchObject({
        files: 'restore',
        force: true,
        expectedConflictDigest: digest,
      });
    }
    expect(calls).toHaveLength(3);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('textbox', { name: /Message/ })).toHaveValue('fixture:textReply');
    // R4068: a restore names the files that no checkpoint holds.
    render(<Toaster />);
    expect(screen.getByText(/6 files were not restored/)).toBeVisible();
    expect(screen.getByText(/media\/e\.mov/)).toBeVisible();
    expect(screen.queryByText(/media\/f\.mov/)).toBeNull();
    expect(screen.getByText(/and 1 more/)).toBeVisible();
  });

  it('keeps the choice open after a missing checkpoint without retrying with force', async () => {
    await open();
    const dialog = await rewindDialog();
    fireEvent.click(dialog.getByRole('button', { name: 'Restore files and rewind' }));
    await advance(500);
    expect(harness.callsTo('sessions.rewind')).toHaveLength(1);
    expect(dialog.queryByRole('button', { name: 'Overwrite and rewind' })).toBeNull();
    fireEvent.click(dialog.getByRole('checkbox', { name: 'Restore files' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Rewind to here' }));
    await advance(500);
    expect(harness.callsTo('sessions.rewind').at(-1)?.input).toMatchObject({ files: 'keep' });
    expect(harness.callsTo('sessions.rewind').at(-1)?.input).not.toHaveProperty('force');
  });
});
