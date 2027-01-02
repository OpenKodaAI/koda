import {
  DICTATION_LANGUAGES,
  type DictationRoute,
  type VoiceSetup,
} from '@koda/contracts/entities/voice';
import { ModelIdSchema, splitModelId } from '@koda/contracts/entities/model';
import { idSchema } from '@koda/contracts/schemas/ids';
import { KodaError } from '../kernel';
import type { DictationPorts, TranscriptionRequest, VoiceProvider } from './voice-ports';

/** The way of one recording: the model of this computer, or one model of a provider. */
type Way = { local: true } | { local: false; modelId: string };
type Recording = Omit<TranscriptionRequest, 'modelId' | 'purpose'>;

const LOCAL_LANGUAGES: readonly string[] = DICTATION_LANGUAGES;

export function modelOf(id: string) {
  const parts = splitModelId(ModelIdSchema.parse(id));
  if (!parts) throw new KodaError('voice.unavailable');
  return { providerId: idSchema('prv').parse(parts.connectionId), model: parts.slug };
}

/** L14 §5.5: what the microphone of the chat uses. Attached recordings have a way of their own. */
export function createDictation(provider: VoiceProvider, ports: DictationPorts) {
  const { speech } = ports;

  /**
   * A model that a person chose comes first. Without a choice the recording stays on this computer
   * if it can. When the chosen model is gone, no other paid model takes its place.
   */
  function way(agentId: string | undefined): Way | undefined {
    const choice = ports.choice();
    const local: Way | undefined = speech.ready() ? { local: true } : undefined;
    if (choice === 'local') return local;
    if (choice !== 'auto')
      return provider.transcribers().includes(choice) ? { local: false, modelId: choice } : local;
    if (local) return local;
    const modelId = provider.paths(agentId).transcription;
    return modelId ? { local: false, modelId } : undefined;
  }

  function route(agentId?: string): DictationRoute | undefined {
    const found = way(agentId);
    if (!found) return undefined;
    return found.local ? { kind: 'local' } : { kind: 'provider', ...modelOf(found.modelId) };
  }

  function setup(): VoiceSetup {
    return {
      with: ports.choice(),
      language: ports.language(),
      route: route() ?? null,
      models: provider.transcribers().map((id) => ModelIdSchema.parse(id)),
      local: speech.status(),
      speech: ModelIdSchema.nullable().parse(provider.paths().speech ?? null),
    };
  }

  async function transcribe(found: Way, recording: Recording): Promise<string> {
    const chosen = ports.language();
    const language = recording.language ?? (chosen === 'auto' ? undefined : chosen);
    if (!found.local)
      return provider.transcribe({
        ...recording,
        language,
        purpose: 'transcription',
        modelId: found.modelId,
      });
    // The page decodes the recording, because the Core has no decoder for what a browser records.
    if (recording.mime !== 'audio/wav') throw new KodaError('voice.unavailable');
    const code = language?.slice(0, 2).toLowerCase();
    return speech.transcribe(
      recording.audio,
      code && LOCAL_LANGUAGES.includes(code) ? code : undefined,
      recording.signal,
    );
  }

  return { way, route, setup, transcribe };
}

export const sameWay = (a: Way | undefined, b: Way) => JSON.stringify(a) === JSON.stringify(b);
