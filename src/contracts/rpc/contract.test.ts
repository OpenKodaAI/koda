import { isContractProcedure } from '@orpc/contract';
import { describe, expect, it } from 'vitest';
import { resolveMeta, type ProcedureMeta } from '../procedure-meta';
import { isValidTopic } from '../topics';
import { IntegrationDetailsSchema } from '../entities/integrations';
import { contract } from './index';
import { meta } from './meta';

function procedurePaths(router: object, prefix = ''): string[] {
  return Object.entries(router).flatMap(([key, value]: [string, unknown]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    if (isContractProcedure(value)) return [path];
    return typeof value === 'object' && value !== null ? procedurePaths(value, path) : [];
  });
}

const paths = procedurePaths(contract);
const all: Record<string, ProcedureMeta> = meta;

function countBy(list: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of list) {
    const ns = p.split('.')[0] ?? p;
    out[ns] = (out[ns] ?? 0) + 1;
  }
  return out;
}

describe('contract', () => {
  it('has metadata for every procedure and no metadata without a procedure (L01 §10.10, L30 §10.24)', () => {
    const metaPaths = Object.keys(meta);
    expect(paths.filter((p) => !metaPaths.includes(p))).toEqual([]);
    expect(metaPaths.filter((p) => !paths.includes(p))).toEqual([]);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it('declares kind, access and a scope for every non-local-only procedure', () => {
    for (const [path, m] of Object.entries(all)) {
      expect(m.kind, path).toMatch(/^(query|command|stream)$/);
      expect(m.access, path).toMatch(/^(local-only|remote-allowed|remote-with-approval)$/);
      if (m.access !== 'local-only')
        expect(resolveMeta(m).scope, path).toMatch(/^(read|chat|approve|manage|observe)$/);
      expect(m.since, path).toMatch(/^\d+\.\d+$/);
    }
  });

  it('only lists topics in the L01 §5.8 grammar', () => {
    for (const [path, m] of Object.entries(all)) {
      const topics = resolveMeta(m).topics;
      if (m.kind !== 'query' && m.topics) throw new Error(`${path}: topics on a ${m.kind}`);
      // Topic functions that read the input are called with a plausible id.
      for (const topic of topics({ id: 'agt_01J0000000000000000000000A' }))
        expect(isValidTopic(topic), `${path}: ${topic}`).toBe(true);
    }
  });

  it('has the M1 through M7 procedure count per namespace', () => {
    expect(countBy(paths)).toEqual({
      system: 13,
      feed: 1,
      streams: 2,
      vault: 6,
      secrets: 9,
      folders: 3,
      audit: 1,
      agents: 30,
      onboarding: 4,
      conversations: 13,
      settings: 8,
      profile: 4,
      app: 9,
      search: 4,
      inbox: 7,
      storage: 15,
      jobs: 1,
      providers: 29,
      runtimes: 13,
      code: 76,
      // M3 (contract 0.4): 75 new = the breakdown's 73 + `needsYou.list`/`count` (Q5, R110)
      messages: 6,
      sessions: 6,
      runs: 9,
      queue: 1,
      chat: 1,
      tools: 4,
      toolCalls: 2,
      shellJobs: 3,
      toolInputs: 1,
      guardrails: 21,
      approvals: 5,
      usage: 4,
      status: 7,
      needsYou: 2,
      // M3 closing (R129, R203): click-to-load remote images.
      media: 5,
      links: 1,
      test: 3,
      memory: 14,
      knowledge: 20,
      skills: 19,
      artifacts: 14,
      frames: 1,
      voice: 8,
      blobs: 2,
      uploads: 5,
      context: 5,
      mcp: 35,
      integrations: 20,
      // M7 (contract 0.8): 94 new, with the two of `search`
      tasks: 29,
      taskSources: 8,
      workflow: 9,
      automations: 23,
      routines: 4,
      eventSubscriptions: 5,
      bridge: 4,
      channels: 5,
      workers: 5,
      notifications: 3,
      // M8 (contract 0.9): 12 new, with three of `usage` and three of `status`
      reports: 6,
      // M9 (contract 0.10)
      computer: 12,
      browser: 5,
      // M10 (L24, L24b)
      remote: 22,
      hosts: 29,
      // M11 (L27, L29), with four of `app`
      updates: 7,
      diagnostics: 3,
    });
    expect(paths).toHaveLength(651);
    // The three test hooks are not in the production contract.
    expect(paths.filter((path) => !path.startsWith('test.'))).toHaveLength(648);
    expect(Object.values(all).filter((entry) => entry.since === '0.9')).toHaveLength(12);
    expect(Object.values(all).filter((entry) => entry.since === '0.12')).toHaveLength(24);
    expect(Object.values(all).filter((entry) => entry.since === '0.11')).toHaveLength(54);
    expect(Object.values(all).filter((entry) => entry.since === '0.10')).toHaveLength(17);
    expect(Object.values(all).filter((entry) => entry.since === '0.8')).toHaveLength(95);
    expect(Object.values(all).filter((entry) => entry.since === '0.7')).toHaveLength(88);
    expect(Object.values(all).filter((entry) => entry.since === '0.6')).toHaveLength(55);
    expect(Object.values(all).filter((entry) => entry.since === '0.5')).toHaveLength(90);
  });

  it('has 81 procedures `since: 0.4` (the M3 freeze plus media and links), none of them sensitive', () => {
    const m3 = Object.entries(all).filter(([, m]) => m.since === '0.4');
    expect(m3).toHaveLength(81);
    for (const [path, m] of m3) expect(m.sensitive ?? false, path).toBe(false);
  });
});

it('L16 AC 31: exposes only unresolved public host grant details without credentials', () => {
  const views = IntegrationDetailsSchema.shape.owedHostGrants;
  const grant = {
    id: 'ihg_01JBN45KXW5M3S6HFQKZ4E2J5W',
    hostId: 'hst_01JBN45KXW5M3S6HFQKZ4E2J5W',
    kind: 'copy',
    status: 'revoke_owed',
    revocation: 'none',
    integrationId: 'github',
    accountLabel: 'Work',
  };
  expect(views.parse(undefined)).toBeUndefined();
  expect(views.parse([grant])).toEqual([grant]);
  for (const change of [
    { status: 'active' },
    { ref: 'local-only' },
    { revokeUrl: 'file:///local' },
  ])
    expect(views.safeParse([{ ...grant, ...change }]).success).toBe(false);
});
