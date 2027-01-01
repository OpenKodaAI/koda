import type { Readable } from 'node:stream';
import type { User } from '@koda/contracts/entities/profile';
import type { MessageEntity } from '@koda/contracts/entities/message';
import type { BridgeAttachments } from './bridge-ports';
import type { AudioBlock } from './voice-ports';
import type { UploadRef } from '@koda/contracts/entities/uploads';
import type { LinkFile } from '@koda/contracts/link/shared';
import type { ModelProfile } from '@koda/contracts/entities/model';
import type { MainCallParams, MainCallResult } from '@koda/contracts/host-bridge';
import type { Principal } from '@koda/contracts/principal';
import type { ContextService } from '@koda/contracts/rpc/context-service';
import type { CommandResult, WriteTx } from '../db';
import type { BlobOwner } from '../storage';

export interface UploadClaims {
  inspect(principal: Principal, uploadId: string): UploadRef;
  claim(tx: WriteTx, principal: Principal, uploadId: string, owner: BlobOwner): UploadRef;
}

export type AttachmentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; image: Uint8Array; mediaType: string }
  | { type: 'file'; data: Uint8Array; mediaType: string; filename: string };

export interface AttachmentRead {
  conversationId: string;
  messageId: string;
  ord: number;
  pages?: string;
}

export interface AdaptOptions {
  modelId?: string;
  /** Original sender for single-use choices and automatic transcription. */
  principal?: Principal;
  /** The current run must independently have access to the attachment. */
  reader?: Principal;
  /** Keep each zero-based position for compaction stubs without adapting the excluded file. */
  skipOrdinals?: ReadonlySet<number>;
  imageSlots?: number;
  runId?: string;
}
export type AttachmentModel = Pick<ModelProfile, 'input' | 'pdfLimits'>;
export interface Attachments {
  attach(
    tx: WriteTx,
    principal: Principal,
    messageId: string,
    uploads: readonly (Pick<UploadRef, 'uploadId'> & { waveform?: number[] | undefined })[],
    transcribeWith?: ReadonlyMap<number, string>,
    runId?: string,
  ): void;
  endTurn(runId: string): void;
  renderImages(tx: WriteTx, messageId: string, index: number): void;
  discardImages(tx: WriteTx, messageId: string, fromIndex: number): void;
  release(tx: WriteTx, messageId: string): void;
  copy(tx: WriteTx, sourceId: string, messageId: string): void;
  /** Internal history replay only. The caller verifies membership of every digest in the archive. */
  import(tx: WriteTx, messageId: string, files: NonNullable<MessageEntity['attachments']>): void;
  list(messageId: string): NonNullable<MessageEntity['attachments']>;
  audio(messageId: string): AudioBlock[];
  parts(
    messageId: string,
    model: AttachmentModel,
    signal?: AbortSignal,
    options?: AdaptOptions,
  ): Promise<AttachmentPart[]>;
  read(input: AttachmentRead): Promise<string>;
}

export type HeldUpload = Pick<UploadRef, 'uploadId'> & { waveform?: number[] | undefined };

/** Files of messages that live on a host (L24b §4.5). */
export interface MirroredFiles {
  /** What the host is told about uploads. They stay with their sender. */
  describe(principal: Principal, uploads: readonly HeldUpload[]): LinkFile[];
  /** Takes the uploads for the runs that carry them. */
  hold(
    tx: WriteTx,
    principal: Principal,
    runIds: readonly string[],
    uploads: readonly HeldUpload[],
  ): LinkFile[];
  /** The same for files of a message that is here already. What still waits is not taken. */
  keep(tx: WriteTx, runIds: readonly string[], files: readonly LinkFile[]): void;
  drop(tx: WriteTx, runId: string): void;
  /** The files that a run carries. */
  carried(runId: string): string[];
  /** All that the message names, with those that still wait for their bytes. */
  of(messageId: string): LinkFile[];
  /** On a host: the files of a message that the desktop gave it. */
  bind(tx: WriteTx, messageId: string, files: readonly LinkFile[]): void;
  /** At the desktop: the files that a message of a host names, as its log tells it. */
  copied(tx: WriteTx, sessionId: string, messageId: string, files: readonly LinkFile[]): void;
  /** The same for the pictures inside it. */
  pictures(tx: WriteTx, sessionId: string, messageId: string): void;
  /** The host has the file from this session, or this session has it from the host. */
  holds(sessionId: string, blobId: string): boolean;
  /** The message has the file, and not only its name. */
  shows(messageId: string, blobId: string): boolean;
  /** This host has sent the bytes. Returns the messages that show them now. */
  arrived(tx: WriteTx, hostId: string, blobId: string): string[];
}

export interface BlobStreams {
  putStream(
    stream: Readable,
    options: { maxBytes: number; owner: BlobOwner; mime?: string },
  ): Promise<{ blobId: string; sizeBytes: number }>;
  getStream(blobId: string): Readable;
}

export interface TemporaryDownload {
  artifactId: string;
  version: number;
  principal: Principal;
  source: Readable;
  hash: string;
  size: number;
  mime: string;
}

export interface InlinePage {
  source: string;
  artifactId: string;
  version: number;
  check(): void;
  make(): Promise<{ data: Uint8Array; omitted: string[] }>;
}

export interface UploadsModule {
  inlinePage(input: InlinePage): Promise<{ blobId: string; omitted: string[] }>;
  download(input: TemporaryDownload): Promise<string>;
  bridge: BridgeAttachments;
  mirrored: MirroredFiles;
  uploads: ContextService<'uploads'>;
  blobs: ContextService<'blobs'>;
  voice: ContextService<'voice'>;
  profile: ContextService<'profile'>;
  claims: UploadClaims;
  attachments: Attachments;
  streams: BlobStreams;
  resolve(input: MainCallParams<'blobs.resolve'>): Promise<MainCallResult<'blobs.resolve'>>;
  clearAvatar(): Promise<CommandResult<User>>;
  recover(): Promise<void>;
  close(): Promise<void>;
  /** Compares each reference with what it stands for. `stopped` ends it between two queries. */
  reconcile(stopped?: AbortSignal): Promise<void>;
  expire(): Promise<void>;
}
