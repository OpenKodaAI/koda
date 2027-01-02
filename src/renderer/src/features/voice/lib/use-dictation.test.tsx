import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Harness } from '@/services/data/test-harness';
import { sha256 } from '@/services/binary';
import { platform } from '@/shared/lib/platform';
import { advance, device, installDevice, showMicrophone, speak } from '../voice-test';
import { encodeWav } from './wav';

installDevice();
const ready = ({ core }: Harness) => {
  core.state.voice.speech.state = 'ready';
};
/** What the model of the computer hears in the sound of the fake decoder. */
async function hears(h: Pick<Harness, 'core'>, text: string) {
  const wav = encodeWav(new Float32Array(16_000).fill(0.25));
  h.core.state.voice.transcripts.set('blb_' + (await sha256(wav)), text);
}

describe('L14 §5.5.1: dictation on this computer', () => {
  it('sends WAV, because the Core cannot read what a browser records', async () => {
    const h = await showMicrophone({ prepare: ready });
    await hears(h, ' Olá, mundo ');
    await speak();
    expect(await screen.findByText('Olá, mundo')).toBeInTheDocument();
    expect(h.callsTo('uploads.begin')[0]?.input).toMatchObject({ name: 'dictation.wav' });
    expect(h.callsTo('voice.transcribe')[0]?.input).toMatchObject({
      upload: { mime: 'audio/wav', durationMs: 1000 },
    });
    expect(device.stopTrack).toHaveBeenCalledOnce();
  });

  it('records on an iPhone, whose browser writes no WebM', async () => {
    device.type = 'audio/mp4';
    const h = await showMicrophone({ target: 'pwa', prepare: ready });
    await hears(h, 'From the phone');
    await speak();
    expect(await screen.findByText('From the phone')).toBeInTheDocument();
  });

  it('says that it heard no words, and puts nothing into the message', async () => {
    const h = await showMicrophone({ prepare: ready });
    await hears(h, '');
    await speak();
    expect(await screen.findByRole('alert')).toHaveTextContent('Koda heard no words.');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps a recording that was not understood, says so once and tries it again', async () => {
    const h = await showMicrophone({ prepare: ready });
    await speak();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not transcribe');
    expect(h.toasts).toHaveLength(0);
    await hears(h, 'Second time');
    fireEvent.click(screen.getByRole('button', { name: 'Retry transcription' }));
    expect(await screen.findByText('Second time')).toBeInTheDocument();
    expect(h.callsTo('uploads.begin')).toHaveLength(1);
  });

  it('asks nobody to transcribe a recording without any sound', async () => {
    device.level = 0;
    const h = await showMicrophone({ prepare: ready });
    await speak();
    expect(screen.getByRole('alert')).toHaveTextContent('The recording holds no sound.');
    expect(h.callsTo('uploads.begin')).toHaveLength(0);
  });

  it('believes no silence that the browser did not measure', async () => {
    Object.assign(device, { level: 0, measure: 'suspended' });
    const h = await showMicrophone({ prepare: ready });
    await hears(h, 'Heard anyway');
    await speak();
    expect(await screen.findByText('Heard anyway')).toBeInTheDocument();
  });
});

describe('L14 §5.5.2: a microphone that does not open', () => {
  it.each([
    ['NotAllowedError', 'This browser does not let Koda use the microphone.'],
    ['NotFoundError', 'No microphone found.'],
    ['NotReadableError', 'Another app may be using it'],
    ['TypeError', 'Could not record. Try again.'],
  ])('%s has its own sentence, and the next press tries again', async (name, words) => {
    device.request.mockRejectedValueOnce(new DOMException('', name));
    await showMicrophone({ prepare: ready });
    await speak();
    expect(screen.getByRole('alert')).toHaveTextContent(words);
    await speak(0.2);
    expect(device.request).toHaveBeenCalledTimes(2);
  });

  it('on the desktop, lets the system ask first and opens nothing after a no', async () => {
    const h = await showMicrophone({
      target: 'desktop',
      prepare: (made) => {
        ready(made);
        made.core.state.voice.speech.microphone = 'not-determined';
        made.core.state.voice.speech.answer = 'denied';
      },
    });
    await speak();
    expect(device.request).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/microphone/);
    // jsdom is no Mac and no Windows, whose systems have a page to open.
    expect(platform).toBe('linux');
    expect(screen.queryByRole('button', { name: /^Open/ })).toBeNull();
    expect(h.callsTo('voice.allowMicrophone').map((c) => c.input)).toMatchObject([
      { action: 'ask' },
    ]);
  });

  it('names the organisation that does not allow it', async () => {
    await showMicrophone({
      target: 'desktop',
      prepare: (made) => {
        ready(made);
        made.core.state.voice.speech.microphone = 'restricted';
      },
    });
    await speak();
    expect(screen.getByRole('alert')).toHaveTextContent('Your organization does not allow');
  });
});

it('releases the microphone when a recording is discarded', async () => {
  await showMicrophone({ prepare: ready });
  fireEvent.click(screen.getByRole('button', { name: 'Dictate' }));
  await advance(500);
  fireEvent.click(screen.getByRole('button', { name: 'Discard recording' }));
  await advance(100);
  expect(device.stopTrack).toHaveBeenCalledOnce();
  expect(screen.queryByRole('alert')).toBeNull();
});
