import { join } from 'node:path';
import { KodaError, workerEntry } from '../../kernel';
import { modelPart, type GuardedFetch } from '../../provider-net';
import { createLocalSpeech, createSpeechEngine, SPEECH_FILES } from '../../speech';
import type { DictationPorts } from '../../uploads';
import { settingOf } from './setting-of';
import type { Kernel } from './types';

/** `onnxruntime-node` has no build for a Mac with an Intel processor. */
const supported = !(process.platform === 'darwin' && process.arch === 'x64');

/** L14 §5.5.1: dictation on this computer, and the microphone of the system. */
export function buildVoice(k: Kernel, d: { dataDir: string; guarded(): GuardedFetch }) {
  const cacheDir = join(d.dataDir, 'cache', 'models');
  const speech = createLocalSpeech({
    ...k,
    cacheDir,
    files: SPEECH_FILES,
    supported,
    async part(url, range, signal) {
      // The cores of the tests have a network of their own.
      if (__KODA_TEST_HOOKS__ && k.ports.network?.testProviderBase)
        throw new KodaError('embedding.download_failed');
      return modelPart(d.guarded())(url, range, signal);
    },
    engine: createSpeechEngine({
      clock: k.clock,
      cacheDir,
      workerUrl: workerEntry(
        import.meta.url,
        '../../../../out/test-readers/speech-worker.mjs',
        'speech-worker.js',
      ),
    }),
  });
  const dictation: DictationPorts = {
    speech,
    choice: () => settingOf(k, 'voice.dictationWith'),
    language: () => settingOf(k, 'voice.dictationLanguage'),
    async microphone(action) {
      const bridge = k.ports.hostBridge;
      if (!bridge) return { state: 'unsupported', openedSettings: false };
      return bridge.call('os.microphone', { action });
    },
  };
  return { speech, dictation };
}
