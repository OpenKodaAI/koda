import type { ChangeFeed, Db, EventPublisher } from '../../db';
import type { Clock, IdGenerator } from '../../kernel';
import type { EngineRuns } from '../../engine';
import type { Blobs } from '../../storage';
import type { TaintStore } from '../../guardrails';
import type { ProviderNet } from '../../provider-net';
import type {
  CompactionInput,
  ModelProfiles,
  TextRedactor,
  MessagesRead,
  TokenAccounting,
  ProviderOptions,
} from '../ports';

export interface RuntimeCounts {
  beforeTokens?: number | undefined;
  afterTokens?: number | undefined;
}
export interface CompactionDeps extends EventPublisher {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  ids: IdGenerator;
  engine: Pick<EngineRuns, 'ctx'>;
  blobs: Blobs;
  taint: Pick<TaintStore, 'state' | 'raise'>;
  net: Pick<ProviderNet, 'oneShot'>;
  messages: Pick<MessagesRead, 'history'>;
  accounting: TokenAccounting;
  profiles: ModelProfiles;
  redactor: TextRedactor;
  prepare?(sessionId: string, modelId: string, signal?: AbortSignal): Promise<CompactionInput>;
  killed(): boolean;
  linkedTask?(conversationId: string): { title: string; description: string } | undefined;
  native?: {
    compact(input: {
      modelId: string;
      threshold: number;
      transcript: string;
      signal: AbortSignal;
    }): Promise<Uint8Array>;
    apply(modelId: string, item: Uint8Array): ProviderOptions;
  };
  runtime?: {
    supports(runtime: string, sessionId?: string): boolean;
    compact(
      sessionId: string,
      signal: AbortSignal,
      focus?: string,
    ): Promise<number | RuntimeCounts>;
  };
}
