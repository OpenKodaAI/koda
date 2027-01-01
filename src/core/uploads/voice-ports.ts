import type * as z from 'zod';
import type { AudioBlockSchema } from '@koda/contracts/entities/message-blocks';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../db';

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
  isReachable(fromModelId: string, toModelId: string, agentId: string | null): boolean;
  transcribe(request: TranscriptionRequest): Promise<string>;
  speak(request: SpeechRequest): Promise<Uint8Array>;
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
