import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router';
import { useState } from 'react';
import { TooltipProvider } from '@/design-system/primitives';
import { DataLayerProvider } from '@/services';
import { setDataLayerForTests } from '@/services/data/runtime';
import { createHarness, type Harness, type HarnessOptions } from '@/services/data/test-harness';
import { initI18n } from '@/shared/i18n';
import { allWords } from '@/test-words';
import { DictationStatus, RecordingBar } from './components/RecordingBar';
import { VoiceButton } from './components/VoiceButton';
import { useDictation } from './lib/use-dictation';
import { voiceFeature } from './manifest';

/** A microphone, a recorder and a decoder without a device. Only for the tests of this feature. */
export const device = {
  /** The samples that the microphone gives. */
  level: 0.5,
  type: 'audio/webm;codecs=opus',
  /** What the browser says about the context that measures. */
  measure: 'running',
  request: vi.fn(),
  stopTrack: vi.fn(),
};

class Recorder extends EventTarget {
  static isTypeSupported = (type: string) => type === device.type;
  state = 'inactive';
  start() {
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
    const data = new Blob([new Uint8Array([26, 69, 223, 163])]);
    this.dispatchEvent(Object.assign(new Event('dataavailable'), { data }));
    this.dispatchEvent(new Event('stop'));
  }
}
class Live {
  state = device.measure;
  createAnalyser = () => ({
    fftSize: 32,
    getFloatTimeDomainData: (samples: Float32Array) => samples.fill(device.level),
  });
  createMediaStreamSource = () => ({ connect: () => undefined });
  close = () => Promise.resolve();
}
class Offline {
  decodeAudioData = () =>
    Promise.resolve({
      numberOfChannels: 1,
      length: 16_000,
      getChannelData: () => new Float32Array(16_000).fill(0.25),
    });
}

let harness: Harness | undefined;
export function installDevice() {
  const original = Object.getOwnPropertyDescriptor(window.navigator, 'mediaDevices');
  beforeEach(async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { webcrypto } = await vi.importActual<{ webcrypto: Crypto }>('node:crypto');
    vi.stubGlobal('crypto', webcrypto);
    Object.assign(device, {
      level: 0.5,
      type: 'audio/webm;codecs=opus',
      measure: 'running',
    });
    device.request.mockReset();
    device.stopTrack.mockReset();
    device.request.mockResolvedValue({ getTracks: () => [{ stop: device.stopTrack }] });
    vi.stubGlobal('MediaRecorder', Recorder);
    vi.stubGlobal('AudioContext', Live);
    vi.stubGlobal('OfflineAudioContext', Offline);
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    Object.defineProperty(window.navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: device.request },
    });
  });
  afterEach(() => {
    setDataLayerForTests(undefined);
    harness?.layer.dispose();
    harness?.core.dispose();
    harness = undefined;
    if (original) Object.defineProperty(window.navigator, 'mediaDevices', original);
    else Reflect.deleteProperty(window.navigator, 'mediaDevices');
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
}

function Box() {
  const [text, setText] = useState('');
  const voice = useDictation(setText);
  return (
    <>
      <DictationStatus voice={voice} />
      {voice.recording ? (
        <RecordingBar recording={voice.recording} onCancel={voice.cancel} />
      ) : null}
      <output>{text}</output>
      <output aria-label="address">{useLocation().pathname}</output>
      <VoiceButton voice={voice} />
    </>
  );
}

export const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

/** The microphone of a message box, without the rest of a conversation. */
export async function showMicrophone(
  options: HarnessOptions & { prepare?: (h: Harness) => void } = {},
  locale: 'en' | 'pt-BR' = 'en',
) {
  initI18n({ voice: allWords(voiceFeature) }, locale);
  const h = createHarness({ target: 'web', params: 'live=off', ...options });
  harness = h;
  options.prepare?.(h);
  setDataLayerForTests(h.layer);
  const view = render(
    <TooltipProvider>
      <DataLayerProvider layer={h.layer}>
        <MemoryRouter initialEntries={['/chat']}>
          <Box />
        </MemoryRouter>
      </DataLayerProvider>
    </TooltipProvider>,
  );
  await advance(50);
  return { ...h, view };
}

/** Presses, speaks for a moment and presses again. */
export async function speak(seconds = 1) {
  fireEvent.click(screen.getByRole('button', { name: 'Dictate' }));
  await advance(seconds * 1000);
  const stop = screen.queryByRole('button', { name: 'Stop dictation' });
  if (stop) fireEvent.click(stop);
  await advance(500);
}
