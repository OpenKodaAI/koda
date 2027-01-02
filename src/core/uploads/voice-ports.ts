import type * as z from 'zod';
import type { AudioBlockSchema } from '@koda/contracts/entities/message-blocks';
import type {
  DictationLanguage,
  DictationWith,
  LocalSpeech,
  MicrophoneAnswer,
} from '@koda/contracts/entities/voice';
import type { Principal } from '@koda/contracts/principal';
import type { ContextCaller } from '@koda/contracts/rpc/context-service';
import type { CommandResult, WriteTx } from '../db';

export type AudioBlock = z.infer<typeof AudioBlockSchema>;
export interface VoicePaths {
  /** Full provider connection + slug. The active agent's audio input model is also eligible for dictation. */
  transcription?: string;
  speech?: string;
}
interface VoiceRequest {
  modelId: string;
  principal: Principal;
  agentId?: string | undefined;
  conversationId?: string | undefined;
  signal?: AbortSignal | undefined;
}
export interface TranscriptionRequest extends VoiceRequest {
  purpose: 'transcription';
  audio: Uint8Array;
  mime: string;
  language?: string | undefined;
}
export interface SpeechRequest extends VoiceRequest {
  purpose: 'speech';
  text: string;
  voice?: string | undefined;
  format: 'wav';
}
/** The paid provider adapter rechecks availability, budget and policy and owns the usage ledger. */
export interface VoiceProvider {
  paths(agentId?: string): VoicePaths;
  /** Every connected model that transcribes, for the choice of a person. */
  transcribers(): string[];
  isReachable(fromModelId: string, toModelId: string, agentId: string | null): boolean;
  transcribe(request: TranscriptionRequest): Promise<string>;
  speak(request: SpeechRequest): Promise<Uint8Array>;
}

/** What dictation needs besides the providers (L14 §5.5.1). */
export interface DictationPorts {
  /** The model that runs on this computer. */
  speech: {
    status(): LocalSpeech;
    ready(): boolean;
    /** `audio/wav`, 16 kHz, mono, 16 bit. */
    transcribe(
      wav: Uint8Array,
      language: string | undefined,
      signal?: AbortSignal,
    ): Promise<string>;
    download(caller: ContextCaller): CommandResult<{ ok: true }>;
    remove(caller: ContextCaller): Promise<CommandResult<{ ok: true }>>;
  };
  choice(): DictationWith;
  language(): DictationLanguage;
  /** The permission of the system, which only the desktop has. */
  microphone(action: 'read' | 'ask' | 'settings'): Promise<MicrophoneAnswer>;
}

export type AppendTranscript = (
  tx: WriteTx,
  messageId: string,
  ord: number,
  blobId: string,
  text: string,
  blockIndex: number | undefined,
) => void;

export interface AudioWriter {
  appendAudio(tx: WriteTx, messageId: string, block: AudioBlock): void;
}
