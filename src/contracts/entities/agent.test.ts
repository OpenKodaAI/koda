import { describe, expect, expectTypeOf, it } from 'vitest';
import type * as z from 'zod';
import type { MascotAccessory, MascotHue, MascotShape } from '../views/agent';
import {
  AGENT_LIMITS,
  AgentPatchSchema,
  AgentSchema,
  CreationFormSchema,
  MascotSpecSchema,
  agentNameKey,
  firstInvalidStep,
  normalizeAgentName,
  validateForm,
  validatePatch,
  type Agent,
  type CreationForm,
} from './agent';

const ULID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const mascot = { seed: 'nova-1', shape: 'circle', hue: 'coral', accessory: 'none' } as const;

function form(overrides: Partial<CreationForm> = {}): CreationForm {
  return {
    templateId: null,
    name: 'Iris',
    role: 'Reviewer',
    description: '',
    mascot: { ...mascot },
    providerId: `prv_${ULID}`,
    modelId: 'claude-sonnet',
    effort: 'medium',
    instructions: '# Role\nYou review pull requests carefully.',
    tools: [{ integrationId: 'github', access: 'read', requiresApproval: true }],
    skills: [],
    disabledSkills: [],
    knowledge: [],
    ...overrides,
  };
}

describe('mascot enums', () => {
  it('match the view types the renderer draws', () => {
    type Spec = z.infer<typeof MascotSpecSchema>;
    expectTypeOf<Spec['shape']>().toEqualTypeOf<MascotShape>();
    expectTypeOf<Spec['hue']>().toEqualTypeOf<MascotHue>();
    expectTypeOf<Spec['accessory']>().toEqualTypeOf<MascotAccessory>();
  });
  it('closes the seed to [a-z0-9-]{1,64}', () => {
    expect(MascotSpecSchema.safeParse(mascot).success).toBe(true);
    expect(MascotSpecSchema.safeParse({ ...mascot, seed: 'Bad Seed' }).success).toBe(false);
    expect(MascotSpecSchema.safeParse({ ...mascot, seed: 'a'.repeat(65) }).success).toBe(false);
    expect(MascotSpecSchema.safeParse({ ...mascot, hue: 'purple' }).success).toBe(false);
  });
});

describe('names (§2 name_key)', () => {
  it('folds case and accents and trims', () => {
    expect(agentNameKey('  Zoë ')).toBe(agentNameKey('zoe'));
    expect(agentNameKey('ÉMILE')).toBe('emile');
    expect(agentNameKey('Data Bot')).not.toBe(agentNameKey('Data-Bot'));
    expect(normalizeAgentName('  é ')).toBe('é');
  });
});

describe('validateForm (§5.1)', () => {
  it('start is always valid', () => {
    expect(validateForm('start', form({ name: '' }))).toEqual({});
  });

  it('identity: name, role, description and mascot rules', () => {
    expect(validateForm('identity', form({ name: ' ', role: '' }))).toEqual({
      name: 'nameRequired',
      role: 'roleRequired',
    });
    expect(validateForm('identity', form({ name: 'x'.repeat(32) }))).toEqual({});
    expect(validateForm('identity', form({ name: 'x'.repeat(33) })).name).toBe('nameLong');
    expect(validateForm('identity', form({ role: 'r'.repeat(41) })).role).toBe('roleLong');
    expect(validateForm('identity', form({ description: 'd'.repeat(281) })).description).toBe(
      'descriptionLong',
    );
    expect(validateForm('identity', form({ mascot: { ...mascot, shape: 'blob' } })).mascot).toBe(
      'mascotInvalid',
    );
  });

  it('identity: a name differing only by case or accents is taken (AC 1)', () => {
    expect(validateForm('identity', form({ name: 'ÍRIS' }), { takenNames: ['iris'] }).name).toBe(
      'nameTaken',
    );
    expect(validateForm('identity', form(), { takenNames: ['Nova'] })).toEqual({});
  });

  it('brain: model required and available, instructions 20–50 000 trimmed', () => {
    expect(validateForm('brain', form({ modelId: '', instructions: 'Hi' }))).toEqual({
      modelId: 'modelRequired',
      instructions: 'instructionsShort',
    });
    expect(validateForm('brain', form(), { isModelAvailable: () => false }).modelId).toBe(
      'modelUnavailable',
    );
    expect(
      validateForm('brain', form({ instructions: `  ${'a'.repeat(19)}  ` })).instructions,
    ).toBe('instructionsShort');
    expect(validateForm('brain', form({ instructions: 'a'.repeat(20) }))).toEqual({});
    expect(validateForm('brain', form({ instructions: 'a'.repeat(50_001) })).instructions).toBe(
      'instructionsLong',
    );
  });

  it('abilities: unknown or repeated integrations are toolUnknown', () => {
    const grant = { integrationId: 'github', access: 'read', requiresApproval: true } as const;
    expect(validateForm('abilities', form({ tools: [grant, grant] })).tools).toBe('toolUnknown');
    expect(
      validateForm('abilities', form(), { isKnownIntegration: (id) => id !== 'github' }).tools,
    ).toBe('toolUnknown');
    expect(validateForm('abilities', form())).toEqual({});
  });

  it('review and all collect every step; firstInvalidStep finds the earliest', () => {
    const bad = form({ name: '', modelId: '', instructions: '' });
    expect(validateForm('review', bad)).toEqual(validateForm('all', bad));
    expect(Object.keys(validateForm('all', bad)).sort()).toEqual(
      ['instructions', 'modelId', 'name'].sort(),
    );
    expect(firstInvalidStep(form({ role: '' }))).toBe('identity');
    expect(firstInvalidStep(form({ instructions: '' }))).toBe('brain');
    expect(firstInvalidStep(form())).toBeNull();
  });
});

describe('CreationFormSchema', () => {
  it('accepts an unfinished draft and rejects unknown keys', () => {
    const draft = form({ name: '', role: '', providerId: '', modelId: '', instructions: '' });
    expect(CreationFormSchema.safeParse(draft).success).toBe(true);
    expect(CreationFormSchema.safeParse({ ...draft, extra: 1 }).success).toBe(false);
    expect(CreationFormSchema.safeParse({ ...draft, templateId: 'tpl-review' }).success).toBe(
      false,
    );
  });
});

describe('AgentPatchSchema (§2 ranges)', () => {
  const ok = (patch: unknown) => AgentPatchSchema.safeParse(patch).success;
  it('rejects an empty patch and unknown fields', () => {
    expect(ok({})).toBe(false);
    expect(ok({ budget: 5 })).toBe(false);
    expect(ok({ permissions: { mode: 'ask', extra: true } })).toBe(false);
  });
  it('applies the identity and instruction limits', () => {
    expect(ok({ name: 'x'.repeat(32) })).toBe(true);
    expect(ok({ name: 'x'.repeat(33) })).toBe(false);
    expect(ok({ name: '   ' })).toBe(false);
    expect(ok({ role: 'r'.repeat(41) })).toBe(false);
    expect(ok({ description: 'd'.repeat(281) })).toBe(false);
    expect(ok({ instructions: ` ${'a'.repeat(19)} ` })).toBe(false);
    expect(ok({ instructions: 'a'.repeat(50_000) })).toBe(true);
  });
  it('applies the brain and limit ranges', () => {
    for (const [patch, valid] of [
      [{ limits: { taskLimit: 1 } }, true],
      [{ limits: { taskLimit: 8 } }, true],
      [{ limits: { taskLimit: 0 } }, false],
      [{ limits: { taskLimit: 9 } }, false],
      [{ limits: { maxSteps: 4 } }, false],
      [{ limits: { maxSteps: 500 } }, true],
      [{ limits: { maxRunMinutes: 241 } }, false],
      [{ temperature: 2 }, true],
      [{ temperature: 2.1 }, false],
      [{ temperature: null }, true],
      [{ maxOutputTokens: 255 }, false],
      [{ maxOutputTokens: null }, true],
      [{ storage: { limitBytes: null } }, true],
      [{ storage: { limitBytes: AGENT_LIMITS.storageLimitBytes.min - 1 } }, false],
      [{ storage: { limitBytes: AGENT_LIMITS.storageLimitBytes.max } }, true],
      [
        {
          storage: {
            extraDirs: Array.from({ length: 21 }, (_, i) => ({ path: `/d${i}`, access: 'read' })),
          },
        },
        false,
      ],
      [{ permissions: { browserProfile: `bpr_${ULID}` } }, true],
      [{ permissions: { browserProfile: 'mine' } }, false],
    ] as const) {
      expect(ok(patch), JSON.stringify(patch).slice(0, 80)).toBe(valid);
    }
  });
});

describe('validatePatch', () => {
  const current = { providerId: `prv_${ULID}`, modelId: 'm1', fallbackModelId: null };
  it('reports nameTaken, fallbackSame and unavailable models', () => {
    expect(validatePatch({ name: 'Nóva' }, current, { takenNames: ['nova'] })).toEqual({
      name: 'nameTaken',
    });
    expect(validatePatch({ fallbackModelId: 'm1' }, current)).toEqual({
      fallbackModelId: 'fallbackSame',
    });
    expect(validatePatch({ modelId: 'm2' }, { ...current, fallbackModelId: 'm2' })).toEqual({
      fallbackModelId: 'fallbackSame',
    });
    expect(
      validatePatch({ modelId: 'gone', fallbackModelId: 'gone-too' }, current, {
        isModelAvailable: () => false,
      }),
    ).toEqual({ modelId: 'modelUnavailable', fallbackModelId: 'modelUnavailable' });
    expect(validatePatch({ fallbackModelId: null, description: 'x' }, current)).toEqual({});
  });
});

describe('AgentSchema', () => {
  it('parses an M1 agent (no runs, usage unknown)', () => {
    const agent: Agent = {
      id: `agt_${ULID}`,
      rev: 1,
      state: 'active',
      name: 'Nova',
      role: 'Team lead',
      description: '',
      mascot: { ...mascot },
      mood: 'idle',
      activity: null,
      providerId: null,
      modelId: null,
      credentialId: null,
      modelStatus: 'missing',
      effort: 'medium',
      fallbackModelId: null,
      fallbackAllowCrossing: false,
      temperature: null,
      maxOutputTokens: null,
      autoCompact: 'auto',
      memoryEnabled: true,
      knowledgeAutoInject: true,
      tools: [],
      disabledSkills: [],
      permissions: {
        mode: 'ask',
        canSendMessages: false,
        canSpendMoney: false,
        canDeleteFiles: false,
        canPublish: false,
        audience: 'only-me',
        browserProfile: 'own',
        externalMemory: 'off',
        externalKnowledge: false,
        externalRuntimeAcks: [],
      },
      storage: {
        limitBytes: AGENT_LIMITS.defaultStorageLimitBytes,
        outputDir: '/home/u/Koda/agents/nova',
        restrictToOutputDir: true,
        extraDirs: [],
        usedBytes: null,
        status: null,
      },
      limits: { taskLimit: 2, maxSteps: 60, maxRunMinutes: 30 },
      workingCount: 0,
      contextUsage: 0,
      counts: { memory: 0, knowledge: 0, skills: 0, routines: 0, artifacts: 0 },
      createdAt: '2026-12-11T10:00:00.000Z',
      updatedAt: '2026-12-11T10:00:00.000Z',
      instructions: 'You lead the team and route the work.',
      instructionsVersion: 1,
      recentActivity: [],
    };
    expect(AgentSchema.parse(agent)).toEqual(agent);
    expect(AgentSchema.safeParse({ ...agent, activity: 'Replying' }).success).toBe(false);
    expect(AgentSchema.safeParse({ ...agent, state: 'deleting' }).success).toBe(false);
  });
});
