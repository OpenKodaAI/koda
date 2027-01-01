import { isContractProcedure } from '@orpc/contract';
import { describe, expect, it } from 'vitest';
import type { AgentPermissions } from '../entities/agent';
import { isAtLeastAsStrict, resolveMeta, type ProcedureMeta } from '../procedure-meta';
import { isValidTopic } from '../topics';
import {
  ActivityInputSchema,
  CreateTeamInputSchema,
  ListInputSchema,
  UpdateInputSchema,
  agentUpdateAccess,
  agentsContract,
  agentsMeta,
  onboardingTeamContract,
  onboardingTeamMeta,
  type AgentAccessRow,
} from './agents';

const ULID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const AGENT = `agt_${ULID}`;
const allMeta: Record<string, ProcedureMeta> = { ...agentsMeta, ...onboardingTeamMeta };

function paths(router: object, prefix: string): string[] {
  return Object.entries(router).flatMap(([key, value]: [string, unknown]) =>
    isContractProcedure(value) ? [`${prefix}.${key}`] : [],
  );
}

describe('agents contract metadata (L01 §3.2, L10 §3)', () => {
  it('has metadata for exactly its procedures: 23 agents.* and 2 onboarding.*', () => {
    expect(paths(agentsContract, 'agents').sort()).toEqual(Object.keys(agentsMeta).sort());
    expect(paths(onboardingTeamContract, 'onboarding').sort()).toEqual(
      Object.keys(onboardingTeamMeta).sort(),
    );
    expect(Object.keys(allMeta)).toHaveLength(25);
  });

  it('names a scope on every procedure that is not local-only', () => {
    for (const [path, m] of Object.entries(allMeta)) {
      if (m.access !== 'local-only') expect(m.scope, path).toBeDefined();
      expect(m.since, path).toBe('0.2');
    }
  });

  it('tags access as L10 §3 does', () => {
    expect(agentsMeta['agents.delete'].access).toBe('local-only');
    expect(onboardingTeamMeta['onboarding.starterTeam'].access).toBe('local-only');
    expect(onboardingTeamMeta['onboarding.createTeam'].access).toBe('local-only');
    expect(agentsMeta['agents.create'].access).toBe('remote-with-approval');
    expect(agentsMeta['agents.duplicate'].access).toBe('remote-with-approval');
    expect(agentsMeta['agents.update'].access).toBe('remote-allowed');
    expect(agentsMeta['agents.update'].accessFor).toBeTypeOf('function');
    const withAccessFor = Object.entries(allMeta).filter(([, m]) => m.accessFor);
    expect(withAccessFor.map(([p]) => p)).toEqual(['agents.create', 'agents.update']);
  });

  it('L13 §5.4: wizard media consent cannot be delegated to a device', () => {
    const access = resolveMeta(agentsMeta['agents.create']).accessFor;
    const tag = (item: object) =>
      access?.({ form: { knowledge: [item] } }, undefined, 'device:dev_1');
    expect(tag({ readImages: 'local' })).toBe('remote-with-approval');
    for (const item of [{ readImages: 'model' }, { ocrModelId: 'o' }, { transcribeMedia: true }])
      expect(tag(item)).toBe('local-only');
  });
  it('marks no agents procedure sensitive (no secret travels through them)', () => {
    for (const m of Object.values(allMeta)) expect(resolveMeta(m).sensitive).toBe(false);
  });

  it('returns topics in the L01 §5.8 grammar for every query', () => {
    for (const [path, m] of Object.entries(allMeta)) {
      for (const topic of resolveMeta(m).topics({ id: AGENT })) {
        expect(isValidTopic(topic), `${path}: ${topic}`).toBe(true);
      }
    }
    expect(resolveMeta(agentsMeta['agents.get']).topics({ id: AGENT })).toEqual([`agent:${AGENT}`]);
    expect(resolveMeta(agentsMeta['agents.list']).topics({})).toEqual(['agents']);
    expect(resolveMeta(agentsMeta['agents.templates']).topics({})).toEqual(['templates']);
  });
});

describe('input limits', () => {
  it('agents.list: state defaults to active, limit ≤ 200 = 200', () => {
    expect(ListInputSchema.parse({})).toEqual({ state: 'active', limit: 200 });
    expect(ListInputSchema.safeParse({ limit: 201 }).success).toBe(false);
    expect(ListInputSchema.safeParse({ state: 'paused' }).success).toBe(false);
  });

  it('agents.activity: limit ≤ 100 = 50', () => {
    expect(ActivityInputSchema.parse({ id: AGENT }).limit).toBe(50);
    expect(ActivityInputSchema.safeParse({ id: AGENT, limit: 101 }).success).toBe(false);
  });

  it('agents.update needs a rev and a non-empty patch', () => {
    expect(
      UpdateInputSchema.safeParse({ id: AGENT, rev: 3, patch: { role: 'Lead' } }).success,
    ).toBe(true);
    expect(UpdateInputSchema.safeParse({ id: AGENT, patch: { role: 'Lead' } }).success).toBe(false);
    expect(UpdateInputSchema.safeParse({ id: AGENT, rev: 3, patch: {} }).success).toBe(false);
    expect(UpdateInputSchema.safeParse({ id: 'agt_x', rev: 3, patch: { role: 'L' } }).success).toBe(
      false,
    );
  });

  it('onboarding.createTeam requires the run key and distinct starters', () => {
    const starters = [{ id: 'lead', name: 'Nova', role: 'Team lead' }];
    expect(CreateTeamInputSchema.safeParse({ starters }).success).toBe(false);
    expect(CreateTeamInputSchema.safeParse({ starters, idempotencyKey: ULID }).success).toBe(true);
    expect(
      CreateTeamInputSchema.safeParse({
        starters: [...starters, ...starters],
        idempotencyKey: ULID,
      }).success,
    ).toBe(false);
    expect(
      CreateTeamInputSchema.safeParse({
        starters: [{ id: 'intern', name: 'X', role: 'Y' }],
        idempotencyKey: ULID,
      }).success,
    ).toBe(false);
  });
});

describe('agents.update accessFor (L10 §3.2, L09 §3.2, L01 AC 26)', () => {
  const permissions: AgentPermissions = {
    mode: 'ask',
    canSendMessages: false,
    canSpendMoney: true,
    canDeleteFiles: false,
    canPublish: false,
    audience: 'workspace',
    browserProfile: 'own',
    externalMemory: 'pinned',
    externalKnowledge: false,
    externalRuntimeAcks: [
      { runtime: 'codex', targetKey: 'local', rows: [{ key: 'scope', letter: 'A' }] },
    ],
  };
  const stored: AgentAccessRow = {
    permissions,
    fallbackAllowCrossing: false,
    tools: [{ integrationId: 'github', access: 'read', requiresApproval: true }],
    modelChangeCrosses: false,
    fallbackChangeCrosses: false,
  };
  const access = (patch: unknown, row: AgentAccessRow | undefined = stored) =>
    agentUpdateAccess(UpdateInputSchema.parse({ id: AGENT, rev: 1, patch }), row);

  it('widening patches are local-only', () => {
    for (const patch of [
      { permissions: { mode: 'auto-edit' } },
      { permissions: { canSendMessages: true } },
      { permissions: { audience: 'anyone' } },
      { permissions: { externalMemory: 'pinned-and-recall' } },
      { permissions: { externalKnowledge: true } },
      { fallbackAllowCrossing: true },
      { tools: [{ integrationId: 'github', access: 'write', requiresApproval: true }] },
      { tools: [{ integrationId: 'github', access: 'read', requiresApproval: false }] },
      { tools: [{ integrationId: 'slack', access: 'read', requiresApproval: true }] },
      {
        externalRuntimeAcks: [
          { runtime: 'codex', targetKey: 'local', rows: [{ key: 'scope', letter: 'N' }] },
        ],
      },
      {
        externalRuntimeAcks: [
          { runtime: 'codex', targetKey: 'local', rows: [{ key: 'denylist', letter: 'A' }] },
        ],
      },
    ]) {
      expect(access(patch), JSON.stringify(patch)).toBe('local-only');
    }
  });

  it('re-pointing a crossing-consented fallback across a boundary is local-only (L04 §7)', () => {
    const consented = { ...stored, fallbackAllowCrossing: true, fallbackChangeCrosses: true };
    const target = `prv_${ULID}:other-model`;
    expect(access({ fallbackModelId: target }, consented)).toBe('local-only');
    // Not crossing, no consent stored, or the consent dropped in the same patch: no widening.
    expect(
      access({ fallbackModelId: target }, { ...consented, fallbackChangeCrosses: false }),
    ).toBe('remote-allowed');
    expect(
      access({ fallbackModelId: target }, { ...consented, fallbackAllowCrossing: false }),
    ).toBe('remote-allowed');
    expect(access({ fallbackModelId: target, fallbackAllowCrossing: false }, consented)).toBe(
      'remote-allowed',
    );
    expect(access({ fallbackModelId: null }, consented)).toBe('remote-allowed');
  });

  it('narrowing and neutral patches stay remote-allowed', () => {
    for (const patch of [
      { permissions: { mode: 'plan', canSpendMoney: false, audience: 'only-me' } },
      { permissions: { canSpendMoney: true, externalMemory: 'off' } },
      { tools: [{ integrationId: 'github', access: 'off', requiresApproval: false }] },
      { tools: [{ integrationId: 'slack', access: 'off', requiresApproval: false }] },
      { externalRuntimeAcks: [] },
      { name: 'Nova', instructions: 'You lead the team and route the work.' },
      { modelId: 'other-model' },
    ]) {
      expect(access(patch), JSON.stringify(patch)).toBe('remote-allowed');
    }
  });

  it('folders, browser profile, limits and crossing model changes need approval', () => {
    for (const patch of [
      { storage: { outputDir: '/home/u/elsewhere' } },
      { storage: { restrictToOutputDir: false } },
      { storage: { extraDirs: [] } },
      { permissions: { browserProfile: 'shared' } },
      { limits: { taskLimit: 3 } },
    ]) {
      expect(access(patch), JSON.stringify(patch)).toBe('remote-with-approval');
    }
    const crossing = { ...stored, modelChangeCrosses: true };
    expect(access({ credentialId: `crd_${ULID}` }, crossing)).toBe('remote-with-approval');
    expect(access({ description: 'x' }, crossing)).toBe('remote-allowed');
  });

  it('fails closed without a stored row and is never weaker than the base tag', () => {
    const neutral = UpdateInputSchema.parse({ id: AGENT, rev: 1, patch: { description: 'x' } });
    expect(agentUpdateAccess(neutral, undefined)).toBe('local-only');
    const accessFor = agentsMeta['agents.update'].accessFor;
    const input = UpdateInputSchema.parse({ id: AGENT, rev: 1, patch: { role: 'Lead' } });
    const tag = accessFor(input, stored, 'device:dev_1');
    expect(isAtLeastAsStrict(tag, agentsMeta['agents.update'].access)).toBe(true);
  });
});
