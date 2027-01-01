import type { CreationForm } from '@koda/contracts/entities/agent';

/**
 * The literal L10 §5.1 validation table (review M1 domain #15), Zod-free so the Core test
 * (`src/core/agents/create.test.ts`, through `agents.validate`) and the renderer test
 * (`services/mock-core/handlers/agent-validate.test.ts`, the mock Core's copy of `validateForm`)
 * run the very same cases. 8 forms × 5 steps = 40 cases. Identity owns name, role, description
 * and mascot; brain owns model and instructions; abilities owns tools; review and all report
 * every field. An agent named "Taken" exists, so a case/accent variant is `nameTaken`.
 */

/** The agent that exists while the table runs. */
export const TAKEN_NAME = 'Taken';

/** A form valid on every step; `providerId` is the caller's connection id. */
export function tableForm(
  providerId: string,
  overrides: Partial<Record<keyof CreationForm, unknown>> = {},
): CreationForm {
  return {
    templateId: null,
    name: 'Rune',
    role: 'Engineer',
    description: 'Writes code.',
    mascot: { seed: 'rune', shape: 'circle', hue: 'moss', accessory: 'none' },
    providerId,
    modelId: 'model-a',
    effort: 'medium',
    instructions: 'You write small, well-tested changes.',
    tools: [],
    skills: [],
    disabledSkills: [],
    knowledge: [],
    ...overrides,
  } as CreationForm;
}

type Expected = Record<string, string>;
export type ValidationRow = [
  overrides: Partial<Record<keyof CreationForm, unknown>>,
  identity: Expected,
  brain: Expected,
  abilities: Expected,
];

export const VALIDATION_STEPS = ['identity', 'brain', 'abilities', 'review', 'all'] as const;
export type ValidationStep = (typeof VALIDATION_STEPS)[number];

export const VALIDATION_TABLE: readonly ValidationRow[] = [
  [{}, {}, {}, {}],
  [{ name: 'taken' }, { name: 'nameTaken' }, {}, {}],
  [{ name: ' TÁKEN ' }, { name: 'nameTaken' }, {}, {}],
  [{ name: '', role: '' }, { name: 'nameRequired', role: 'roleRequired' }, {}, {}],
  [
    { name: 'x'.repeat(40), role: 'y'.repeat(41), description: 'z'.repeat(281) },
    { name: 'nameLong', role: 'roleLong', description: 'descriptionLong' },
    {},
    {},
  ],
  [
    { providerId: '', modelId: '', instructions: 'too short' },
    {},
    { modelId: 'modelRequired', instructions: 'instructionsShort' },
    {},
  ],
  [
    { mascot: { seed: 'BAD SEED', shape: 'blob', hue: 'moss', accessory: 'none' } },
    { mascot: 'mascotInvalid' },
    {},
    {},
  ],
  [
    {
      instructions: 'i'.repeat(50_001),
      tools: [
        { integrationId: 'github', access: 'read', requiresApproval: true },
        { integrationId: 'github', access: 'write', requiresApproval: false },
      ],
    },
    {},
    { instructions: 'instructionsLong' },
    { tools: 'toolUnknown' },
  ],
];

/** The 40 cases: each row on each step with the errors that step reports. */
export function validationCases(
  providerId: string,
): { step: ValidationStep; form: CreationForm; errors: Expected }[] {
  return VALIDATION_TABLE.flatMap(([overrides, identity, brain, abilities]) => {
    const form = tableForm(providerId, overrides);
    const every = { ...identity, ...brain, ...abilities };
    const byStep = { identity, brain, abilities, review: every, all: every };
    return VALIDATION_STEPS.map((step) => ({ step, form, errors: byStep[step] }));
  });
}
