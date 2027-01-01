import type { Clock, IdGenerator, Logger } from '../kernel';
import type {
  Db,
  ReaderPool,
  ChangeFeed,
  EventPublisher,
  SettingsRepository,
  KernelMeta,
} from '../db';
import type { AgentAccounting, AgentQuota } from '../storage';
import type { ModelDownload } from './models';
import type { RankRequest } from './ranking';
import type { Match } from './embedding-ports';

export type Vector = readonly number[] | Float32Array;
export type InputMode = 'query' | 'passage';
export interface ProviderProfile {
  revision: string;
  dimensions: number;
  recallFloor: number;
  vectorOnlyFloor: number;
}
export interface EmbeddingProvider {
  profile(providerId: string, model: string): ProviderProfile | undefined;
  countPassage(providerId: string, model: string): (text: string) => number;
  estimateCost(providerId: string, model: string, tokens: number): number | null;
  permit(providerId: string, model: string, tokens: number): Promise<boolean>;
  /** The adapter enforces the provider boundary and records one ledger row per actual request. */
  embed(input: {
    providerId: string;
    model: string;
    revision: string;
    texts: string[];
    mode: InputMode;
    signal: AbortSignal;
  }): Promise<readonly Vector[]>;
}
export interface LocalInference {
  embed(texts: string[], mode: InputMode, signal: AbortSignal): Promise<readonly Vector[]>;
  ocr(image: Uint8Array, signal: AbortSignal): Promise<string>;
  rank?(input: RankRequest, signal: AbortSignal): Promise<Match[]>;
  close(): Promise<void>;
}
export interface EmbeddingDeps extends EventPublisher {
  vectorEnabled?: boolean;
  logger?: Pick<Logger, 'warn'>;
  db: Db;
  readers?: Pick<ReaderPool, 'stream'> | undefined;
  clock: Clock;
  ids: IdGenerator;
  feed: ChangeFeed;
  settings: SettingsRepository;
  meta: KernelMeta;
  cacheDir: string;
  download: ModelDownload;
  provider: EmbeddingProvider;
  providerLock?: {
    held(providerId: string): boolean;
    onUnlocked(fn: () => void): () => void;
  };
  local: LocalInference;
  quota: AgentQuota & Pick<AgentAccounting, 'ensureMeasured'>;
  estimateTokens: (text: string) => number;
}
