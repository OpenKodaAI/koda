import type { LocalSpeech, MicrophoneState } from '@koda/contracts/entities/voice';
import { fail, result } from '../kernel';
import type { MockState } from '../state';
import type { ContextHandlers } from './types';

const BYTES = 251_846_613;
const STEPS = 20;
const STEP_MS = 400;

/** The speech model of this computer and its microphone (L14 §5.5.1, §5.5.2). */
export class MockSpeech {
  supported = true;
  state: LocalSpeech['state'] = 'absent';
  received = 0;
  problem: LocalSpeech['problem'];
  /** The next download ends with this. */
  fails: LocalSpeech['problem'];
  microphone: MicrophoneState = 'unsupported';
  /** What the question of the system is answered with. */
  answer: MicrophoneState = 'granted';
  private step: unknown;

  view(): LocalSpeech {
    return {
      supported: this.supported,
      state: this.state,
      name: 'Whisper small',
      host: 'huggingface.co',
      bytes: BYTES,
      received: this.received,
      ...(this.problem ? { problem: this.problem } : {}),
    };
  }

  /** Twenty steps of a download, or up to the failure that a test asked for. */
  download(state: MockState) {
    if (this.state === 'downloading' || this.state === 'ready') return;
    const { timers } = state.kernel;
    this.state = 'downloading';
    this.problem = undefined;
    const next = () => {
      this.received = Math.min(BYTES, this.received + Math.ceil(BYTES / STEPS));
      if (this.fails) {
        this.state = 'failed';
        this.problem = this.fails;
        this.fails = undefined;
      } else if (this.received === BYTES) this.state = 'ready';
      else this.step = timers.setTimeout(next, STEP_MS);
      state.kernel.change('voice', null, 'invalidate');
    };
    this.step = timers.setTimeout(next, STEP_MS);
  }

  remove(state: MockState) {
    state.kernel.timers.clearTimeout(this.step as never);
    this.state = 'absent';
    this.problem = undefined;
    this.received = 0;
  }
}

export const speechHandlers = {
  'voice.downloadModel': (_, { state, kernel }) => {
    const { speech } = state.voice;
    if (!speech.supported) fail('voice.unavailable');
    speech.download(state);
    return result({ ok: true as const }, kernel.change('voice', null, 'invalidate'));
  },
  'voice.removeModel': (_, { state, kernel }) => {
    state.voice.speech.remove(state);
    return result({ ok: true as const }, kernel.change('voice', null, 'invalidate'));
  },
  'voice.microphone': (_, { state }) => ({ state: state.voice.speech.microphone }),
  'voice.allowMicrophone': ({ action }, { state, kernel }) => {
    const { speech } = state.voice;
    if (action === 'ask' && speech.microphone === 'not-determined')
      speech.microphone = speech.answer;
    return result(
      { state: speech.microphone, openedSettings: action === 'settings' },
      kernel.change('voice', null, 'invalidate'),
    );
  },
} satisfies ContextHandlers;
