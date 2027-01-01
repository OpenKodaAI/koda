import { isContractProcedure } from '@orpc/contract';
import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import { resolveMeta, type ProcedureMeta } from '../procedure-meta';
import { isValidTopic } from '../topics';
import { JobFrameSchema, storageContract, storageMeta } from './storage';

const ULID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const GRANT = 'AbCdEfGhIjKlMnOpQrSt_-';
const KEY = '01JABCDEFGHJKMNPQRSTVWXYZ1';

function procedures(router: object, prefix = ''): [string, unknown][] {
  return Object.entries(router).flatMap(([key, value]: [string, unknown]): [string, unknown][] => {
    const path = prefix ? `${prefix}.${key}` : key;
    if (isContractProcedure(value)) return [[path, value]];
    return typeof value === 'object' && value !== null ? procedures(value, path) : [];
  });
}

const byPath = new Map(procedures(storageContract));
const metaOf = (path: string): ProcedureMeta =>
  (storageMeta as Record<string, ProcedureMeta>)[path] ?? expect.unreachable(path);

function input(path: string): z.ZodType {
  const procedure = byPath.get(path);
  if (!isContractProcedure(procedure)) throw new Error(`no procedure ${path}`);
  const schema = procedure['~orpc'].inputSchema;
  if (!(schema instanceof z.ZodType)) throw new Error(`no zod input for ${path}`);
  return schema;
}

const accepts = (path: string, value: unknown) => input(path).safeParse(value).success;

describe('storage contract (L02 §3)', () => {
  it('declares the 17 M1 procedures, each with metadata, and nothing else', () => {
    expect([...byPath.keys()].sort()).toEqual(Object.keys(storageMeta).sort());
    expect(byPath.size).toBe(17);
    expect([...byPath.keys()].sort()).toEqual(
      [
        'app.storageStats',
        'jobs.watch',
        'storage.backup',
        'storage.checkIntegrity',
        'storage.clearCache',
        'storage.deleteBackup',
        'storage.export',
        'storage.import',
        'storage.importAgents',
        'storage.inspectImport',
        'storage.lastImportReport',
        'storage.listBackups',
        'storage.rebuildProjections',
        'storage.recount',
        'storage.restore',
        'storage.stats',
        'storage.wipe',
      ].sort(),
    );
  });

  it('access follows L02 §3: only recount, clearCache and jobs.watch leave the desktop', () => {
    const remote = Object.entries(storageMeta)
      .filter(([, m]) => m.access !== 'local-only')
      .map(([path]) => path)
      .sort();
    expect(remote).toEqual(['jobs.watch', 'storage.clearCache', 'storage.recount']);
    for (const path of [
      'storage.restore',
      'storage.import',
      'storage.importAgents',
      'storage.export',
      'storage.inspectImport',
      'storage.wipe',
      'storage.deleteBackup',
    ]) {
      expect(metaOf(path).access).toBe('local-only');
    }
    for (const m of Object.values(storageMeta)) {
      const r = resolveMeta(m);
      if (r.access !== 'local-only') expect(r.scope).not.toBeNull();
      for (const topic of r.topics({})) expect(isValidTopic(topic)).toBe(true);
    }
  });

  it('kinds match the L02 §3 table', () => {
    for (const [path, m] of Object.entries(storageMeta)) {
      const expected = [
        'storage.stats',
        'storage.listBackups',
        'storage.lastImportReport',
        'app.storageStats',
      ].includes(path)
        ? 'query'
        : path === 'jobs.watch'
          ? 'stream'
          : 'command';
      expect(m.kind, path).toBe(expected);
    }
  });

  it('no storage procedure carries a secret, so none is sensitive (L03 §3)', () => {
    for (const m of Object.values(storageMeta)) expect(resolveMeta(m).sensitive).toBe(false);
  });

  it('destructive commands require their typed confirmation value', () => {
    expect(accepts('storage.restore', { backupId: 'daily-2026-12-11', confirm: 'restore' })).toBe(
      true,
    );
    expect(accepts('storage.restore', { backupId: 'daily-2026-12-11' })).toBe(false);
    expect(accepts('storage.restore', { backupId: '../koda', confirm: 'restore' })).toBe(false);
    expect(accepts('storage.import', { archiveId: GRANT, confirm: 'replace' })).toBe(true);
    expect(accepts('storage.import', { archiveId: GRANT, confirm: 'restore' })).toBe(false);
    expect(accepts('storage.wipe', { confirm: 'delete-all' })).toBe(true);
    expect(accepts('storage.wipe', { confirm: 'delete-all', alsoWorkspaceFiles: true })).toBe(true);
    expect(accepts('storage.wipe', {})).toBe(false);
    expect(accepts('storage.wipe', { confirm: 'delete' })).toBe(false);
  });

  it('export and inspectImport take a path grant; a plain path is invalid input (AC 42)', () => {
    expect(accepts('storage.export', { destination: GRANT })).toBe(true);
    expect(accepts('storage.export', { destination: '/home/u/Koda.koda.zip' })).toBe(false);
    expect(accepts('storage.inspectImport', { archive: GRANT })).toBe(true);
    expect(accepts('storage.inspectImport', { archive: '/home/u/Koda.koda.zip' })).toBe(false);
  });

  it('inputs are strict and accept the optional idempotency key on commands', () => {
    expect(accepts('storage.backup', { idempotencyKey: KEY })).toBe(true);
    expect(accepts('storage.backup', { extra: 1 })).toBe(false);
    expect(accepts('storage.stats', {})).toBe(true);
    expect(accepts('storage.stats', { extra: 1 })).toBe(false);
  });

  it('importAgents: agt ids, 1..1000, include flags default to false', () => {
    const ok = input('storage.importAgents').safeParse({
      archiveId: GRANT,
      agentIds: [`agt_${ULID}`],
    });
    expect(ok.success && ok.data).toMatchObject({
      include: { memory: false, knowledgeFiles: false, conversations: false },
    });
    expect(accepts('storage.importAgents', { archiveId: GRANT, agentIds: [] })).toBe(false);
    expect(accepts('storage.importAgents', { archiveId: GRANT, agentIds: ['agent-1'] })).toBe(
      false,
    );
    expect(
      accepts('storage.importAgents', {
        archiveId: GRANT,
        agentIds: [`agt_${ULID}`],
        include: { memory: true, secrets: true },
      }),
    ).toBe(false);
  });

  it('rebuildProjections takes 1..6 known projections', () => {
    expect(accepts('storage.rebuildProjections', { which: ['fts', 'agent-storage'] })).toBe(true);
    expect(accepts('storage.rebuildProjections', { which: [] })).toBe(false);
    expect(accepts('storage.rebuildProjections', { which: ['everything'] })).toBe(false);
  });

  it('recount and clearCache take an optional agent id', () => {
    expect(accepts('storage.recount', {})).toBe(true);
    expect(accepts('storage.clearCache', { agentId: `agt_${ULID}` })).toBe(true);
    expect(accepts('storage.clearCache', { agentId: 'all' })).toBe(false);
  });

  it('jobs.watch takes a job id and yields snapshot and end frames', () => {
    expect(accepts('jobs.watch', { jobId: `job_${ULID}` })).toBe(true);
    expect(accepts('jobs.watch', { jobId: `agt_${ULID}` })).toBe(false);
    expect(
      JobFrameSchema.safeParse({
        type: 'snapshot',
        value: { status: 'leased', progress: { done: 1, total: null, phase: 'vacuum' } },
        cursor: 3,
      }).success,
    ).toBe(true);
    expect(JobFrameSchema.safeParse({ type: 'end', reason: 'shutdown' }).success).toBe(true);
  });
});
