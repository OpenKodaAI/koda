import type * as z from 'zod';
import type { FormKnowledgeItemSchema } from '@koda/contracts/entities/agent-form';
import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import type { ContextCaller, ContextService } from '@koda/contracts/rpc/context-service';
import type { WriteTx } from '../db';

export interface KnowledgeHit {
  itemId: string;
  docId: string;
  chunk: number;
  ref: string;
  title: string;
  headingPath: string;
  text: string;
  url?: string;
}
export interface KnowledgeQuery {
  agentId: string;
  runId: string;
  query: string;
  limit: number;
  external: boolean;
  mode: 'auto' | 'search';
  itemIds?: readonly string[];
  signal?: AbortSignal;
}

export interface KnowledgeModule {
  service: ContextService<'knowledge'>;
  prepare(
    items: readonly z.infer<typeof FormKnowledgeItemSchema>[],
    caller: ContextCaller,
  ): Promise<{
    bind(tx: WriteTx, agentId: string): void;
    dispose(): Promise<void>;
  }>;
  retrieve(input: KnowledgeQuery): Promise<KnowledgeHit[]>;
  citations(runId: string, answer: string): Extract<MessageBlockEntity, { type: 'sources' }> | null;
  deleteForAgent(tx: WriteTx, agentId: string): void;
}

import type { Db, ChangeFeed, KernelMeta, EventPublisher } from '../db';
import type { Clock, RandomSource, IdGenerator, Logger } from '../kernel';
import type { Embeddings } from '../memory';
import type { UploadClaims, MediaWorker } from '../uploads';
import type { Jobs, JobRunner, Blobs, PathGrants, AgentAccounting } from '../storage';
import type { SecretRedactor } from '../secrets';
import type { TaintStore } from '../guardrails';
import type { IngestWorker } from './worker';
import type { KnowledgeSources } from './source-ports';
export type * from './source-ports';
export interface KnowledgeDeps extends EventPublisher, KnowledgeSources {
  db: Db;
  feed: ChangeFeed;
  meta: KernelMeta;
  clock: Clock;
  random: RandomSource;
  ids: IdGenerator;
  logger: Pick<Logger, 'warn'>;
  jobs: Jobs;
  runner: JobRunner;
  blobs: Blobs;
  paths: PathGrants;
  quota: Pick<AgentAccounting, 'ensureMeasured' | 'assertQuota' | 'reserve' | 'applyDelta'>;
  claims: UploadClaims;
  media: MediaWorker;
  worker?: IngestWorker;
  embeddings: Embeddings;
  redactor: Pick<SecretRedactor, 'redact' | 'containsSecret'>;
  taint: Pick<TaintStore, 'fileMarked' | 'hasFileMark' | 'raise'>;
  estimateTokens(text: string): number;
  originalPath?(blobId: string): string | undefined;
  accountChange?(listener: (id: string, reason: 'expired' | 'removed') => void): () => void;
}
