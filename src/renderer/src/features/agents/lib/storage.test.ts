import { describe, expect, it } from 'vitest';
import type { AgentStorage } from '@/domain';
import {
  GB,
  MB,
  clearCache,
  defaultOutputDir,
  defaultStorage,
  folderSlug,
  freeBytes,
  releaseArtifacts,
  restoreArtifacts,
  splitBytes,
  storageStatus,
  toBytes,
  totalOf,
  usageRatio,
} from './storage';

function storage(
  used: { artifacts: number; memory?: number; knowledge?: number; cache?: number },
  limit: number | null,
): AgentStorage {
  const breakdown = { memory: 0, knowledge: 0, cache: 0, ...used };
  return {
    usedBytes: totalOf(breakdown),
    limitBytes: limit,
    breakdown,
    outputDir: '~/Koda/agents/test',
    restrictToOutputDir: true,
    extraDirs: [],
  };
}

describe('storage usage', () => {
  it('reports the used share of the limit and null when unlimited', () => {
    expect(usageRatio(storage({ artifacts: GB }, 4 * GB))).toBe(0.25);
    expect(usageRatio(storage({ artifacts: GB }, null))).toBeNull();
    expect(usageRatio(storage({ artifacts: GB }, 0))).toBe(1);
  });

  it('is ok below 80%, near from 80% and full at or above the limit', () => {
    expect(storageStatus(storage({ artifacts: 79 * MB }, 100 * MB))).toBe('ok');
    expect(storageStatus(storage({ artifacts: 80 * MB }, 100 * MB))).toBe('near');
    expect(storageStatus(storage({ artifacts: 100 * MB }, 100 * MB))).toBe('full');
    expect(storageStatus(storage({ artifacts: 120 * MB }, 100 * MB))).toBe('full');
    expect(storageStatus(storage({ artifacts: 900 * GB }, null))).toBe('ok');
  });

  it('never reports negative free space', () => {
    expect(freeBytes(storage({ artifacts: GB }, 5 * GB))).toBe(4 * GB);
    expect(freeBytes(storage({ artifacts: 6 * GB }, 5 * GB))).toBe(0);
    expect(freeBytes(storage({ artifacts: GB }, null))).toBeNull();
  });
});

describe('storage changes', () => {
  it('frees the size of deleted artifacts and adds it back on undo', () => {
    const before = storage({ artifacts: 100 * MB, memory: 10 * MB }, GB);
    const after = releaseArtifacts(before, [{ sizeBytes: 30 * MB }, { sizeBytes: 20 * MB }]);
    expect(after.breakdown.artifacts).toBe(50 * MB);
    expect(after.usedBytes).toBe(60 * MB);
    const undone = restoreArtifacts(after, [{ sizeBytes: 30 * MB }, { sizeBytes: 20 * MB }]);
    expect(undone.usedBytes).toBe(before.usedBytes);
  });

  it('never drops the artifact share below zero', () => {
    const after = releaseArtifacts(storage({ artifacts: MB }, GB), [{ sizeBytes: 5 * MB }]);
    expect(after.breakdown.artifacts).toBe(0);
  });

  it('clears only the cache and records when', () => {
    const before = storage({ artifacts: 100 * MB, cache: 40 * MB }, GB);
    const after = clearCache(before, '2026-12-10T10:00:00.000Z');
    expect(after.breakdown.cache).toBe(0);
    expect(after.breakdown.artifacts).toBe(100 * MB);
    expect(after.usedBytes).toBe(100 * MB);
    expect(after.lastCleanedAt).toBe('2026-12-10T10:00:00.000Z');
  });
});

describe('sizes and folders', () => {
  it('splits bytes into the largest readable unit and back', () => {
    expect(splitBytes(5 * GB)).toEqual({ value: 5, unit: 'GB' });
    expect(splitBytes(512 * MB)).toEqual({ value: 512, unit: 'MB' });
    expect(splitBytes(1.5 * 1024 * GB)).toEqual({ value: 1.5, unit: 'TB' });
    expect(toBytes(2.5, 'GB')).toBe(2.5 * GB);
  });

  it('derives a safe default output folder from the name', () => {
    expect(folderSlug('Revisor de Código')).toBe('revisor-de-codigo');
    expect(folderSlug('  !!  ')).toBe('agent');
    expect(defaultOutputDir('CI watch')).toBe('~/Koda/agents/ci-watch');
  });

  it('starts new agents empty under a 5 GB limit', () => {
    const fresh = defaultStorage('Nova');
    expect(fresh.usedBytes).toBe(0);
    expect(fresh.limitBytes).toBe(5 * GB);
    expect(fresh.outputDir).toBe('~/Koda/agents/nova');
    expect(storageStatus(fresh)).toBe('ok');
  });
});
