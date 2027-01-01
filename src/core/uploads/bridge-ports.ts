import type { Readable } from 'node:stream';
import type { UploadRef } from '@koda/contracts/entities/uploads';
import type { WriteTx } from '../db';

export interface BridgeFile {
  name: string;
  size: number;
  voice?: boolean;
  download(maxBytes: number, signal?: AbortSignal): Promise<Readable>;
}
export interface BridgeNotice {
  name: string;
  key:
    | 'upload.too_large'
    | 'upload.quota'
    | 'upload.not_found'
    | 'upload.image_too_large'
    | 'bridge.voice_not_transcribed';
}
export interface BridgeIntake {
  uploads: UploadRef[];
  notices: BridgeNotice[];
  transcripts: string[];
}
export interface InboundFiles {
  agentId: string;
  conversationId: string;
  files: readonly BridgeFile[];
  signal?: AbortSignal;
  /** The account owner exposes only the currently acknowledged opt-in from local settings. */
  voiceChoice(): { modelId: string; acknowledgedAt: number } | undefined;
  budgetAllows(): boolean;
  createMessage(tx: WriteTx, input: BridgeIntake): string;
}

export interface OutboundFile {
  blobId: string;
  maxBytes: number;
  createdInRun(blobId: string): boolean;
  approved(blobId: string): Promise<boolean>;
  send(stream: Readable): Promise<void>;
}

export interface BridgeAttachments {
  receive(input: InboundFiles): Promise<string>;
  send(input: OutboundFile): Promise<void>;
}
