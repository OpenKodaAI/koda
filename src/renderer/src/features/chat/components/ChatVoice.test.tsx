import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import {
  createHarness,
  fixtureId,
  wrapClient,
  installCrypto,
  addVoiceFixture,
  type Harness,
} from '@/services/data/test-harness';
import { setDataLayerForTests } from '@/services/data/runtime';
import { initI18n } from '@/shared/i18n';
import { voiceFeature } from '@/features/voice';
import { allWords } from '@/test-words';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { resetChatStore } from '../store/chat-store';
import { renderChatPage } from './chat-page-fixture';
initI18n({ chat: { en, 'pt-BR': ptBR }, voice: allWords(voiceFeature) }, 'en');
installCrypto();

const bytes = new Uint8Array([26, 69, 223, 163, 100, 1]);
const mime = 'audio/webm;codecs=opus';
let h: Harness;
const track = vi.fn();
const request = vi.fn();
const analyser = vi.fn((data: Float32Array) => data.fill(0.5));
const close = vi.fn();
const started = vi.fn();
const stopped = vi.fn();
class Recorder extends EventTarget {
  static isTypeSupported = (type: string) => type === mime;
  state = 'inactive';
  constructor(_stream: MediaStream, options: MediaRecorderOptions) {
    super();
    expect(options.mimeType).toBe(mime);
  }
  start() {
    this.state = 'recording';
    started();
  }
  stop() {
    stopped();
    this.state = 'inactive';
    this.dispatchEvent(
      Object.assign(new Event('dataavailable'), { data: new Blob([bytes], { type: mime }) }),
    );
    this.dispatchEvent(new Event('stop'));
  }
}
class SoundContext {
  createAnalyser() {
    return { getFloatTimeDomainData: analyser, fftSize: 32, disconnect: vi.fn() };
  }
  createMediaStreamSource() {
    return { connect: vi.fn(), disconnect: vi.fn() };
  }
  close = close;
}
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const transcript = 'Draft from the fake transcriber';
const spoken = 'Read this message';
const open = async (available = true, reject = false, audioReady?: Promise<void>) => {
  let refused = reject;
  h = createHarness({
    target: 'web',
    params: 'live=off',
    client: (core) =>
      wrapClient(core.client, (path, call) => {
        if (path === 'blobs.read' && audioReady)
          return async (input, options) => {
            const reply = await call(input, options);
            await audioReady;
            return reply;
          };
        if (path !== 'voice.transcribe') return call;
        return async (input, options) => {
          if (refused) {
            refused = false;
            throw new KodaError('voice.unavailable');
          }
          return call(input, options);
        };
      }),
  });
  if (available) await addVoiceFixture(h, { bytes, durationMs: 1400, transcript, spoken });
  setDataLayerForTests(h.layer);
  const view = renderChatPage(h.layer, '/chat/dm-nova');
  await advance(200);
  await screen.findByRole('textbox', { name: /Message Nova/ });
  return view;
};
const box = () => screen.getByRole('textbox', { name: /Message Nova/ });
const record = async () => {
  fireEvent.click(await screen.findByRole('button', { name: /^Dictate/ }));
  await advance(400);
  return screen.findByRole('button', { name: 'Stop dictation' });
};
async function openMessageMenu() {
  fireEvent.change(box(), { target: { value: spoken } });
  fireEvent.keyDown(box(), { key: 'Enter' });
  await advance(20000);
  const row = (await screen.findByText(spoken)).closest('article')!;
  const more = within(row).getByRole('button', { name: 'More' });
  fireEvent.pointerDown(more, { button: 0, ctrlKey: false });
  return row;
}
const mediaDevices = Object.getOwnPropertyDescriptor(window.navigator, 'mediaDevices');
const originalUrl = URL.createObjectURL,
  originalRevoke = URL.revokeObjectURL;
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  resetChatStore();
  vi.clearAllMocks();
  vi.stubGlobal('MediaRecorder', Recorder);
  vi.stubGlobal('AudioContext', SoundContext);
  request.mockResolvedValue({ getTracks: () => [{ stop: track }] });
  Object.defineProperty(window.navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: request },
  });
  Object.defineProperties(URL, {
    createObjectURL: { configurable: true, value: vi.fn(() => 'blob:local-speech') },
    revokeObjectURL: { configurable: true, value: vi.fn() },
  });
});
afterEach(() => {
  setDataLayerForTests(undefined);
  h.layer.dispose();
  h.core.dispose();
  if (mediaDevices) Object.defineProperty(window.navigator, 'mediaDevices', mediaDevices);
  else Reflect.deleteProperty(window.navigator, 'mediaDevices');
  Object.defineProperties(URL, {
    createObjectURL: { configurable: true, value: originalUrl },
    revokeObjectURL: { configurable: true, value: originalRevoke },
  });
  vi.useRealTimers();
});
describe('L14 §5.5: dictation and speech', () => {
  it('says at the microphone what is missing, and leads from reading aloud to its settings', async () => {
    await open(false);
    expect(screen.queryByRole('link', { name: /speech|dictat/i })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Dictate' }));
    const asked = await screen.findByRole('dialog', { name: 'Speak instead of typing' });
    expect(within(asked).getByRole('button', { name: /^Use on this computer \(/ })).toBeEnabled();
    expect(request).not.toHaveBeenCalled();
    expect(h.callsTo('voice.downloadModel')).toHaveLength(0);
    fireEvent.keyDown(asked, { key: 'Escape' });
    await openMessageMenu();
    expect(await screen.findByRole('menuitem', { name: 'Set up reading aloud' })).toBeEnabled();
    expect(screen.queryByRole('menuitem', { name: 'Read aloud' })).toBeNull();
    expect(h.callsTo('voice.speak')).toHaveLength(0);
  });
  it('reads with a voice of the system when no model speaks, and stops with the conversation', async ({
    onTestFinished,
  }) => {
    onTestFinished(() => void vi.stubGlobal('speechSynthesis', undefined));
    const speak = vi.fn();
    const cancel = vi.fn();
    class Utterance extends EventTarget {
      voice: unknown;
      lang = '';
      constructor(readonly text: string) {
        super();
      }
    }
    vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
    vi.stubGlobal(
      'speechSynthesis',
      Object.assign(new EventTarget(), {
        getVoices: () => [
          { name: 'Far', lang: 'en-US', localService: false, default: true },
          { name: 'Near', lang: 'en-US', localService: true, default: false },
        ],
        speak,
        cancel,
      }),
    );
    const view = await open(false);
    const row = await openMessageMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Read aloud' }));
    expect(speak).toHaveBeenCalledOnce();
    expect(speak.mock.calls[0]?.[0]).toMatchObject({ text: spoken, voice: { name: 'Near' } });
    expect(h.callsTo('voice.speak')).toHaveLength(0);
    await advance(300);
    fireEvent.pointerDown(within(row).getByRole('button', { name: 'More' }), {
      button: 0,
      ctrlKey: false,
    });
    expect(await screen.findByRole('menuitem', { name: 'Stop reading' })).toBeEnabled();
    view.unmount();
    expect(cancel).toHaveBeenCalledOnce();
  });
  it('leaves the draft editable when the user declines microphone access', async () => {
    await open();
    request.mockRejectedValueOnce(new DOMException('Permission denied', 'NotAllowedError'));
    fireEvent.change(box(), { target: { value: 'Still here' } });
    fireEvent.click(await screen.findByRole('button', { name: /^Dictate/ }));
    await advance(200);
    expect(
      await screen.findByText(/^This browser does not let Koda use the microphone\. Allow it/),
    ).toBeInTheDocument();
    expect(box()).toHaveValue('Still here');
    expect(h.callsTo('uploads.begin')).toHaveLength(0);
  });
  it('records mono into measured bars, inserts text into the draft and never sends it automatically', async () => {
    await open();
    fireEvent.change(box(), { target: { value: 'Typed' } });
    const stop = await record();
    expect(request).toHaveBeenCalledWith({ audio: { channelCount: 1 } });
    expect(analyser).toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
    fireEvent.click(stop);
    await advance(500);
    await waitFor(() => expect(box()).toHaveValue('Typed ' + transcript));
    expect(track).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(h.callsTo('voice.transcribe')[0]?.input).toMatchObject({
      upload: { mime: 'audio/webm', durationMs: 1400 },
      agentId: fixtureId('agt', 'nova'),
    });
    expect(h.callsTo('sessions.send')).toHaveLength(0);
    expect(h.callsTo('uploads.cancel')).toHaveLength(0);
  });
  it('discards a recording, releases tracks and opens no upload', async () => {
    await open();
    await record();
    fireEvent.click(screen.getByRole('button', { name: 'Discard recording' }));
    await advance(200);
    expect(track).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(h.callsTo('uploads.begin')).toHaveLength(0);
    expect(box()).toHaveValue('');
  });
  it('retries transcription on the same receipt and keeps typed input on failure', async () => {
    await open(true, true);
    fireEvent.change(box(), { target: { value: 'Keep' } });
    fireEvent.click(await record());
    await advance(500);
    const retry = await screen.findByRole('button', { name: 'Retry transcription' });
    expect(box()).toHaveValue('Keep');
    fireEvent.click(retry);
    await advance(500);
    await waitFor(() => expect(box()).toHaveValue('Keep ' + transcript));
    expect(h.callsTo('uploads.begin')).toHaveLength(1);
    expect(h.callsTo('uploads.commit')).toHaveLength(1);
  });
  it('stops tracks when the microphone request resolves after unmount', async () => {
    let resolve!: (s: unknown) => void;
    request.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const page = await open();
    fireEvent.click(screen.getByRole('button', { name: /^Dictate/ }));
    await advance(0);
    expect(request).toHaveBeenCalledOnce();
    page.unmount();
    resolve({ getTracks: () => [{ stop: track }] });
    await advance(50);
    expect(track).toHaveBeenCalledTimes(1);
    expect(started).not.toHaveBeenCalled();
  });
  it('stops at the ten-minute limit using the elapsed clock', async () => {
    await open();
    await record();
    await advance(600000);
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledTimes(1);
  });
  it('requests speech from the selected message, plays the local blob and follows actual media time', async () => {
    let release!: () => void;
    const ready = new Promise<void>((resolve) => {
      release = resolve;
    });
    await open(true, false, ready);
    const row = await openMessageMenu();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Read aloud' }));
    await advance(500);
    expect(h.callsTo('voice.speak').at(-1)?.input).toMatchObject({
      messageId: row.getAttribute('data-message-id'),
    });
    await waitFor(() => expect(h.callsTo('blobs.read')).toHaveLength(1));
    expect(row.querySelector('audio')).toBeNull();
    release();
    await waitFor(() =>
      expect(row.querySelector('audio')).toHaveAttribute('src', 'blob:local-speech'),
    );
    const audio = row.querySelector('audio')!;
    expect(
      decodeURIComponent(
        audio.querySelector<HTMLTrackElement>('track[kind="captions"]')?.src ?? '',
      ),
    ).toContain(spoken);
    const play = vi.spyOn(audio, 'play').mockResolvedValue();
    const pause = vi.spyOn(audio, 'pause').mockImplementation(() => {});
    fireEvent.click(within(row).getByRole('button', { name: 'Play' }));
    expect(play).toHaveBeenCalledOnce();
    fireEvent.play(audio);
    await advance(400);
    const slider = within(row).getByRole('slider');
    expect(slider).toHaveValue('0');
    audio.currentTime = 0.5;
    fireEvent.timeUpdate(audio);
    expect(slider).toHaveValue('0.5');
    fireEvent.change(slider, { target: { value: '1' } });
    expect(audio.currentTime).toBe(1);
    fireEvent.click(within(row).getByRole('button', { name: /Playback speed/ }));
    expect(audio.playbackRate).toBe(1.5);
    fireEvent.click(within(row).getByRole('button', { name: 'Pause' }));
    expect(pause).toHaveBeenCalledOnce();
  });
});
