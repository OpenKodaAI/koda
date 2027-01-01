import type { AgentStorage } from '@koda/contracts/entities/agent-import';
import type { ContextService } from '@koda/contracts/rpc/context-service';
import type { WriteTx } from '../db';

export type UsageDelta = Partial<AgentStorage['breakdown']>;
export interface SpaceReservation {
  /** Release after the owner commits the actual delta, or on any aborted write. */
  release(): void;
}

export interface AgentQuota {
  assertQuota(agentId: string, bytes: number): void;
  reserve(agentId: string, bytes: number): SpaceReservation;
  reserveWorkspace(bytes: number, operation: 'upload' | 'artifact'): SpaceReservation;
  applyDelta(tx: WriteTx, agentId: string, delta: UsageDelta): void;
}

export interface AgentAccounting extends AgentQuota {
  storage: ContextService<'agents'>['storage'];
  /** Only inside the creation transaction, after binding all imported owners. */
  assertImportQuota(agentId: string): void;
  /** Await once before reserving growth for an unmeasured agent. */
  ensureMeasured(agentId: string): Promise<void>;
  summary(agentId: string): Pick<AgentStorage, 'usedBytes' | 'status'>;
  /** The same for a page of agents, in one statement (L10 R5686). */
  summaries(
    agentIds: readonly string[],
  ): ReadonlyMap<string, Pick<AgentStorage, 'usedBytes' | 'status'>>;
  /** Call inside the transaction that changes the effective output folder. */
  invalidate(tx: WriteTx, agentId: string): void;
  recount(agentId?: string): { jobId: string };
  clearCache(agentId?: string): { freedBytes: number };
  rebuild(): Promise<void>;
  onLimitChanged(tx: WriteTx, agentId: string): void;
}

export type AgentFolders = Pick<AgentStorage, 'outputDir' | 'extraDirs' | 'restrictToOutputDir'>;

export interface ArchiveLimits {
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
}

export interface ArchiveEntry {
  name: string;
  type: 'file' | 'directory';
  size: number;
  compressedSize?: number;
}

export interface ArchiveFile {
  name: string;
  bytes: Buffer;
  /** Preserve the source mode for review only. It does not authorize execution. */
  mode: number;
}
