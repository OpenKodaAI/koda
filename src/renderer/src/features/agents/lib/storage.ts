import type { AgentStorage, Artifact, StorageBreakdown } from '@/domain';

export const KB = 1024;
export const MB = 1024 ** 2;
export const GB = 1024 ** 3;
export const TB = 1024 ** 4;

export type SizeUnit = 'MB' | 'GB' | 'TB';
const unitBytes: Record<SizeUnit, number> = { MB, GB, TB };

/** Limit choices offered as one click. */
export const limitPresets = [1 * GB, 5 * GB, 10 * GB, 25 * GB] as const;

/** Usage at or above this share of the limit warns. */
export const NEAR_LIMIT = 0.8;

export const storageCategories = ['artifacts', 'knowledge', 'memory', 'cache'] as const;
export type StorageCategory = (typeof storageCategories)[number];

export type StorageStatus = 'ok' | 'near' | 'full';

export function totalOf(breakdown: StorageBreakdown): number {
  return breakdown.artifacts + breakdown.memory + breakdown.knowledge + breakdown.cache;
}

/** Used share of the limit (can exceed 1), or `null` when unlimited. */
export function usageRatio(storage: Pick<AgentStorage, 'usedBytes' | 'limitBytes'>): number | null {
  if (storage.limitBytes === null) return null;
  if (storage.limitBytes <= 0) return 1;
  return storage.usedBytes / storage.limitBytes;
}

export function storageStatus(
  storage: Pick<AgentStorage, 'usedBytes' | 'limitBytes'>,
): StorageStatus {
  const ratio = usageRatio(storage);
  if (ratio === null) return 'ok';
  if (ratio >= 1) return 'full';
  if (ratio >= NEAR_LIMIT) return 'near';
  return 'ok';
}

/** Space left under the limit (never negative), or `null` when unlimited. */
export function freeBytes(storage: Pick<AgentStorage, 'usedBytes' | 'limitBytes'>): number | null {
  if (storage.limitBytes === null) return null;
  return Math.max(0, storage.limitBytes - storage.usedBytes);
}

function withBreakdown(storage: AgentStorage, breakdown: StorageBreakdown): AgentStorage {
  return { ...storage, breakdown, usedBytes: totalOf(breakdown) };
}

/** Storage after deleting these artifacts from disk. */
export function releaseArtifacts(
  storage: AgentStorage,
  removed: Pick<Artifact, 'sizeBytes'>[],
): AgentStorage {
  const bytes = removed.reduce((sum, item) => sum + item.sizeBytes, 0);
  return withBreakdown(storage, {
    ...storage.breakdown,
    artifacts: Math.max(0, storage.breakdown.artifacts - bytes),
  });
}

/** Storage after putting deleted artifacts back (undo). */
export function restoreArtifacts(
  storage: AgentStorage,
  restored: Pick<Artifact, 'sizeBytes'>[],
): AgentStorage {
  const bytes = restored.reduce((sum, item) => sum + item.sizeBytes, 0);
  return withBreakdown(storage, {
    ...storage.breakdown,
    artifacts: storage.breakdown.artifacts + bytes,
  });
}

/** Storage after clearing the cache and logs. */
export function clearCache(storage: AgentStorage, now: string): AgentStorage {
  return { ...withBreakdown(storage, { ...storage.breakdown, cache: 0 }), lastCleanedAt: now };
}

/** Splits bytes into a value in the largest unit that keeps it ≥ 1 (MB at least). */
export function splitBytes(bytes: number): { value: number; unit: SizeUnit } {
  const unit: SizeUnit = bytes >= TB ? 'TB' : bytes >= GB ? 'GB' : 'MB';
  return { value: Math.round((bytes / unitBytes[unit]) * 100) / 100, unit };
}

export function toBytes(value: number, unit: SizeUnit): number {
  return Math.round(value * unitBytes[unit]);
}

/** Folder-safe slug of an agent name. */
export function folderSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'agent'
  );
}

export function defaultOutputDir(name: string): string {
  return `~/Koda/agents/${folderSlug(name)}`;
}

/** Storage for a freshly created agent: 5 GB limit, nothing written yet. */
export function defaultStorage(name: string): AgentStorage {
  const breakdown: StorageBreakdown = { artifacts: 0, memory: 0, knowledge: 0, cache: 0 };
  return {
    usedBytes: 0,
    limitBytes: 5 * GB,
    breakdown,
    outputDir: defaultOutputDir(name),
    restrictToOutputDir: true,
    extraDirs: [],
  };
}
