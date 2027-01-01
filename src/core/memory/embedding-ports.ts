import type { MemoryKind } from '@koda/contracts/entities/memory';
import type { ChunkInput, Prepared, ChunkConsent } from './chunk-cache';
import type { ContextService } from '@koda/contracts/rpc/context-service';
import type { VectorCorpus, WriteTx } from '../db';

export type EmbeddingService = Pick<
  ContextService<'memory'>,
  'embeddingStatus' | 'setEmbeddingModel' | 'acceptModelDownload' | 'resumeEmbedding'
>;
export type Corpus = VectorCorpus;
export interface Retrieval {
  corpus: Corpus;
  agentId: string;
  query: string;
  mode: 'auto' | 'search';
  limit: number;
  /** A near-duplicate comparison cannot use lexical hits on their own. */
  requireVector?: true;
  includeWorkspace?: boolean;
  workspaceOnly?: boolean;
  excludeTainted?: boolean;
  kind?: MemoryKind;
  runId?: string;
  itemIds?: readonly string[];
  signal?: AbortSignal;
}

export interface Match {
  seq: number;
  score: number;
  lexicalRank: number | null;
  vectorRank: number | null;
  cosine: number | null;
}

export interface Embeddings {
  vectorBytes(agentId: string): { memory: number; knowledge: number };
  chunksHeld(): boolean;
  prepareChunks(
    chunks: readonly ChunkInput[],
    consent: ChunkConsent,
    signal?: AbortSignal,
  ): Promise<Prepared>;
  idle(): Promise<void>;
  /** Starts to fill in the vectors that are missing (L02 §2.4). It ends by itself later. */
  repair(): void;
  service: EmbeddingService;
  acceptOcrDownload: ContextService<'knowledge'>['acceptOcrDownload'];
  retrieve(input: Retrieval): Promise<Match[]>;
  /** Mark rows for the active index and any replacement in the same owner transaction. */
  changed(tx: WriteTx, corpus: Corpus, seqs: readonly number[]): void;
  remove(tx: WriteTx, corpus: Corpus, seqs: readonly number[]): void;
  ocr(image: Uint8Array, signal?: AbortSignal): Promise<string>;
  start(): Promise<void>;
  close(): Promise<void>;
}
