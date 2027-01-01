import type { AssembledTurn, HistoryEntry, ProviderOptions } from './ports';
import type { ContextService } from '@koda/contracts/rpc/context-service';
import type { ContextSnapshot, ContextSection } from '@koda/contracts/entities/compaction';
import type { WriteTx } from '../db';

export interface CompactionMeasure {
  turn(entries: readonly HistoryEntry[]): number;
  estimate(
    entries: readonly HistoryEntry[],
    preamble: string | null,
  ): Pick<AssembledTurn, 'categories' | 'estimateTokens'>;
}

export interface CompactionInput {
  entries: readonly HistoryEntry[];
  measure?: CompactionMeasure | undefined;
}

export interface CompactionBoundary {
  measure?: CompactionMeasure | undefined;
  sessionId: string;
  trigger: 'auto' | 'overflow' | 'window_change';
  targetTokens: number;
  entries?: readonly HistoryEntry[];
  runId?: string;
  prefixTokens?: number;
  projected?: number;
  signal?: AbortSignal;
}

export interface Compactions {
  project(
    sessionId: string,
    all: readonly HistoryEntry[],
    modelId: string,
  ): {
    entries: readonly HistoryEntry[];
    preamble: string | null;
    providerOptions: ProviderOptions | undefined;
  };
  busy(id: string): boolean;
  inspect(id: string, rows: ContextSection[]): void;
  service: ContextService<'context'>;
  beforeCall(input: CompactionBoundary): Promise<void>;
  snapshot(sessionId: string): ContextSnapshot;
  inherit(tx: WriteTx, fromSessionId: string, toSessionId: string, throughSeq: number): void;
}
