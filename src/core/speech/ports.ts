import type { ContextCaller } from '@koda/contracts/rpc/context-service';
import type { LocalSpeech } from '@koda/contracts/entities/voice';
import type { ChangeFeed, CommandResult, Db, KernelMeta } from '../db';
import type { Clock, Logger } from '../kernel';
import type { SpeechFile } from './model';

/** Bytes `from` up to but not including `to` of one pinned file. */
export type PartDownload = (
  url: string,
  range: { from: number; to: number },
  signal: AbortSignal,
) => Promise<Uint8Array>;

/** Hears one recording. Only this file's neighbour `engine.ts` starts the worker behind it. */
export interface SpeechEngine {
  transcribe(wav: Uint8Array, language: string | undefined, signal?: AbortSignal): Promise<string>;
  /** Gives back the memory of the model, which loads again with the next recording. */
  release(): Promise<void>;
  close(): Promise<void>;
}

export interface SpeechDeps {
  db: Db;
  feed: ChangeFeed;
  meta: KernelMeta;
  clock: Clock;
  logger: Pick<Logger, 'warn'>;
  /** `cache/models` of the data directory. */
  cacheDir: string;
  files: readonly SpeechFile[];
  /** False where the runtime of the model has no build. */
  supported: boolean;
  part: PartDownload;
  engine: SpeechEngine;
}

type Done = CommandResult<{ ok: true }>;
/** Dictation without a provider: the model on this computer, and the consent to fetch it. */
export interface LocalSpeechModule {
  status(): LocalSpeech;
  ready(): boolean;
  /** `audio/wav`, 16 kHz, mono, 16 bit. */
  transcribe(wav: Uint8Array, language: string | undefined, signal?: AbortSignal): Promise<string>;
  download(caller: ContextCaller): Done;
  /** Ends a download, or deletes the model. */
  remove(caller: ContextCaller): Promise<Done>;
  /** Looks at the disk, and with `resume` goes on with a download that did not finish. */
  start(options: { resume: boolean }): Promise<void>;
  /** The end of the download that runs now. */
  idle(): Promise<void>;
  close(): Promise<void>;
}
