import type { ContextService } from '@koda/contracts/rpc/context-service';
import type { HistoryTransfer } from '../engine';
import { KodaError, type DomainBus } from '../kernel';
import type { SkillsModule, sanitizeImportFile, renderSkill, skillDirectories } from '../skills';
import type * as Storage from '../storage';
import type { AgentsContext } from './context';

export interface AgentTransferDeps {
  history: HistoryTransfer;
  skills: Pick<SkillsModule, 'prepareImport' | 'exportFiles'>;
  archives: Pick<
    typeof Storage,
    | 'validateArchiveEntries'
    | 'readValidatedFolder'
    | 'readValidatedZip'
    | 'AGENT_ARCHIVE_LIMITS'
    | 'SKILL_ARCHIVE_LIMITS'
  >;
  renderSkill: typeof renderSkill;
  skillDirectories: typeof skillDirectories;
  sanitizeImportFile: typeof sanitizeImportFile;
  blobs: Storage.Blobs;
  accounting: Pick<Storage.AgentAccounting, 'reserveWorkspace' | 'assertImportQuota'>;
  domainBus: DomainBus;
  paths?: Storage.PathGrants | undefined;
  bridge?: Storage.StorageBridge | undefined;
  verifySource(path: string): void;
  resolveModel(slug: string): { providerId: string; modelId: string } | null;
  redact(text: string): string;
}

export type AgentTransferService = Omit<ContextService<'agents'>, 'storage'>;
export interface AgentTransfer extends Storage.AgentImportTarget {
  service: AgentTransferService;
  /** Remove expired reviews and their temporary references. */
  maintain(): void;
  close(): void;
}

export interface TransferContext extends AgentTransferDeps {
  agents: AgentsContext;
  dataDir: string;
}

export function expired(): never {
  throw new KodaError('import.expired');
}
