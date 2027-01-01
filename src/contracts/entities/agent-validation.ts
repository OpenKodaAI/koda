import * as z from 'zod';
import {
  CREATION_STEPS,
  type AgentPatch,
  type CreationForm,
  type CreationStep,
} from './agent-form';
import { AGENT_LIMITS, MascotSpecSchema } from './agent-parts';

/** L10 §5.1 validation, shared by the renderer and the Core. Re-exported by `entities/agent.ts`. */

/** Error keys of §5.1 (`create.errors.<key>` in the renderer). */
export const AGENT_FIELD_ERRORS = [
  'nameRequired',
  'nameLong',
  'nameTaken',
  'roleRequired',
  'roleLong',
  'descriptionLong',
  'modelRequired',
  'modelUnavailable',
  'fallbackSame',
  'instructionsShort',
  'instructionsLong',
  'mascotInvalid',
  'toolUnknown',
  'dirInvalid',
  'dirForbidden',
  'dirNotWritable',
  'limitRange',
] as const;
export const AgentFieldErrorSchema = z.enum(AGENT_FIELD_ERRORS);
export type AgentFieldError = z.infer<typeof AgentFieldErrorSchema>;

export const FORM_ERROR_FIELDS = [
  'name',
  'role',
  'description',
  'mascot',
  'modelId',
  'instructions',
  'tools',
] as const;
export const StepErrorsSchema = z.partialRecord(z.enum(FORM_ERROR_FIELDS), AgentFieldErrorSchema);
export type StepErrors = z.infer<typeof StepErrorsSchema>;

export const PATCH_ERROR_FIELDS = ['name', 'modelId', 'fallbackModelId', 'tools'] as const;
export type PatchErrors = Partial<Record<(typeof PATCH_ERROR_FIELDS)[number], AgentFieldError>>;

/** What validation needs from outside the form; absent checks are skipped (the Core passes all). */
export interface AgentValidationContext {
  /** Names of the other non-deleting agents (compared by `agentNameKey`). */
  takenNames?: readonly string[];
  /**
   * L04: the model exists in an enabled profile of a connected provider. `providerId` is null for
   * a fallback, whose connection the model profile itself names.
   */
  isModelAvailable?: (modelId: string, providerId: string | null) => boolean;
  /** L16: the integration exists in the catalogue. */
  isKnownIntegration?: (integrationId: string) => boolean;
}

/** Stored display form of a name: trimmed, NFC (§2 `name`). */
export function normalizeAgentName(name: string): string {
  return name.trim().normalize('NFC');
}

/** §2 `name_key`: trimmed, accents folded, lower-case. Also used for template names. */
export function agentNameKey(name: string): string {
  return name.trim().normalize('NFKD').replace(/\p{M}/gu, '').normalize('NFC').toLowerCase();
}

function isNameTaken(name: string, taken: readonly string[] | undefined): boolean {
  if (!taken || taken.length === 0) return false;
  const key = agentNameKey(name);
  return taken.some((other) => agentNameKey(other) === key);
}

function toolsError(
  tools: readonly { integrationId: string }[],
  ctx: AgentValidationContext,
): AgentFieldError | undefined {
  const seen = new Set<string>();
  for (const { integrationId } of tools) {
    if (seen.has(integrationId)) return 'toolUnknown';
    seen.add(integrationId);
    if (ctx.isKnownIntegration && !ctx.isKnownIntegration(integrationId)) return 'toolUnknown';
  }
  return undefined;
}

function validateIdentity(form: CreationForm, ctx: AgentValidationContext, out: StepErrors): void {
  const name = form.name.trim();
  if (!name) out.name = 'nameRequired';
  else if (name.length > AGENT_LIMITS.nameMax) out.name = 'nameLong';
  else if (isNameTaken(name, ctx.takenNames)) out.name = 'nameTaken';
  const role = form.role.trim();
  if (!role) out.role = 'roleRequired';
  else if (role.length > AGENT_LIMITS.roleMax) out.role = 'roleLong';
  if (form.description.length > AGENT_LIMITS.descriptionMax) out.description = 'descriptionLong';
  if (!MascotSpecSchema.safeParse(form.mascot).success) out.mascot = 'mascotInvalid';
}

function validateBrain(form: CreationForm, ctx: AgentValidationContext, out: StepErrors): void {
  if (!form.modelId || !form.providerId) out.modelId = 'modelRequired';
  else if (ctx.isModelAvailable && !ctx.isModelAvailable(form.modelId, form.providerId))
    out.modelId = 'modelUnavailable';
  const instructions = form.instructions.trim().length;
  if (instructions < AGENT_LIMITS.instructionsMin) out.instructions = 'instructionsShort';
  else if (instructions > AGENT_LIMITS.instructionsMax) out.instructions = 'instructionsLong';
}

/**
 * §5.1 for one creation step (`review` and `all` check every step); `agents.validate` calls this.
 * The renderer's Zod-free copy (`mock-core/handlers/agent-validate.ts`) runs the same literal
 * table in its test (AC 2, `test/fixtures/agent-validation-table.ts`).
 */
export function validateForm(
  step: CreationStep | 'all',
  form: CreationForm,
  ctx: AgentValidationContext = {},
): StepErrors {
  const errors: StepErrors = {};
  const all = step === 'review' || step === 'all';
  if (all || step === 'identity') validateIdentity(form, ctx, errors);
  if (all || step === 'brain') validateBrain(form, ctx, errors);
  if (all || step === 'abilities') {
    const tools = toolsError(form.tools, ctx);
    if (tools) errors.tools = tools;
  }
  return errors;
}

/** First step with an error (Review jumps back to it), or null. */
export function firstInvalidStep(
  form: CreationForm,
  ctx: AgentValidationContext = {},
): CreationStep | null {
  return (
    CREATION_STEPS.slice(0, -1).find(
      (step) => Object.keys(validateForm(step, form, ctx)).length > 0,
    ) ?? null
  );
}

/**
 * The §5.1 rules an `AgentPatch` can still break after its schema parsed: name uniqueness, model
 * and fallback availability, `fallbackSame`, tool catalogue. `current` is the stored agent.
 */
export function validatePatch(
  patch: AgentPatch,
  current: { providerId: string | null; modelId: string | null; fallbackModelId: string | null },
  ctx: AgentValidationContext = {},
): PatchErrors {
  const errors: PatchErrors = {};
  if (patch.name !== undefined && isNameTaken(patch.name, ctx.takenNames))
    errors.name = 'nameTaken';
  const providerId = patch.providerId ?? current.providerId;
  const modelId = patch.modelId ?? current.modelId;
  const touchesModel = patch.providerId !== undefined || patch.modelId !== undefined;
  if (touchesModel) {
    if (!providerId || !modelId) errors.modelId = 'modelRequired';
    else if (ctx.isModelAvailable && !ctx.isModelAvailable(modelId, providerId))
      errors.modelId = 'modelUnavailable';
  }
  const fallback =
    patch.fallbackModelId !== undefined ? patch.fallbackModelId : current.fallbackModelId;
  if (fallback !== null && (touchesModel || patch.fallbackModelId !== undefined)) {
    if (fallback === modelId) errors.fallbackModelId = 'fallbackSame';
    else if (
      patch.fallbackModelId !== undefined &&
      ctx.isModelAvailable &&
      !ctx.isModelAvailable(fallback, null)
    )
      errors.fallbackModelId = 'modelUnavailable';
  }
  if (patch.tools) {
    const tools = toolsError(patch.tools, ctx);
    if (tools) errors.tools = tools;
  }
  return errors;
}
