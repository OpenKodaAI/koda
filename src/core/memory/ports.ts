import type { Clock, IdGenerator, RandomSource, Logger } from '../kernel';
import type { Db, ChangeFeed, EventPublisher, KernelMeta, SettingsRepository } from '../db';
import type { ApprovalsService, TaintStore } from '../guardrails';
import type { SecretRedactor } from '../secrets';
import type { ProviderNet } from '../provider-net';
import type { ModelPolicy, ResolvedRole } from '../model-policy';
import type { NativeRuntime, OneShotRequest } from '../runtimes';
import type { AgentQuota } from '../storage';
import type { Embeddings } from './embedding-ports';

import type { MemoryEntry } from '@koda/contracts/entities/memory';
import type { createMemory } from './memory';
import type { WriteTx } from '../db';
export type * from './embedding-ports';

export interface MemoryRecall {
  pins(agentId: string): MemoryEntry[];
  recall(
    agentId: string,
    query: string,
    limit: number,
    signal?: AbortSignal,
  ): Promise<MemoryEntry[]>;
}
export type MemoryModule = ReturnType<typeof createMemory>;

export type Text = Pick<MemoryEntry, 'title' | 'content' | 'kind'>;
export type MemoryBlock = {
  messageId: string;
  memoryId: string;
  replacesApprovalId?: string;
} & (
  | {
      status: 'saved' | 'updated' | 'pending';
      text: string;
      approvalId?: string;
      warning?: 'memory.pin_limit';
    }
  | { status: 'rejected'; approvalId: string }
);
export interface MemoryDeps extends EventPublisher {
  db: Db;
  feed: ChangeFeed;
  clock: Clock;
  logger: Pick<Logger, 'warn'>;
  ids: IdGenerator;
  random: RandomSource;
  settings: SettingsRepository;
  meta: KernelMeta;
  embeddings: Embeddings;
  estimateTokens(text: string): number;
  dayOf(at: number): string;
  quota: Pick<AgentQuota, 'applyDelta'>;
  approvals: Pick<ApprovalsService, 'raise' | 'supersedeProposal'>;
  taint: Pick<TaintStore, 'raise' | 'state'>;
  redactor: Pick<SecretRedactor, 'containsSecret'>;
  appendBlock(tx: WriteTx, block: MemoryBlock): void;
  policy: Pick<ModelPolicy, 'resolveRole'>;
  net: Pick<ProviderNet, 'oneShot'>;
  permit(modelId: string, agentId: string, tokens: number, role: ResolvedRole): Promise<boolean>;
  roleCalls?(): {
    oneShot(
      input: OneShotRequest,
      scope: { forModelId: string; role: ResolvedRole; current(): boolean },
    ): ReturnType<NativeRuntime['oneShot']>;
  };
}
export type ImportNote = Text & { pinned?: boolean; scope?: 'agent' | 'workspace' };
export interface ImportReview {
  accept: readonly number[];
  pin: readonly number[];
}
