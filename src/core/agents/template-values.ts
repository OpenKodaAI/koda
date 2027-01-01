import {
  AGENT_LIMITS,
  MascotSpecSchema,
  type CreationForm,
  type MascotSpec,
} from '@koda/contracts/entities/agent';
import { isId } from '@koda/contracts/ids';
import { KodaError } from '../kernel';
import { requireAgent, type AgentsContext } from './context';
import type { ToolGrant } from './ports';
import { mascotOf } from './view';

/** What a template is made of, from an agent or from a form. */
export interface TemplateValues {
  sourceAgentId?: string;
  role: string;
  description: string;
  mascot: MascotSpec;
  providerId: string | null;
  modelId: string | null;
  effort: string;
  instructions: string;
  tools: readonly ToolGrant[];
  librarySkills: readonly string[];
}

/** A form's values as a template (§5.8): fails `agent.invalid` when the form cannot be shown. */
export function valuesFromForm(form: CreationForm): TemplateValues {
  const mascot = MascotSpecSchema.safeParse(form.mascot);
  const role = form.role.trim();
  if (!mascot.success)
    throw new KodaError('agent.invalid', { params: { mascot: 'mascotInvalid' } });
  if (role.length > AGENT_LIMITS.roleMax)
    throw new KodaError('agent.invalid', { params: { role: 'roleLong' } });
  if (form.description.length > AGENT_LIMITS.descriptionMax)
    throw new KodaError('agent.invalid', { params: { description: 'descriptionLong' } });
  const instructions = form.instructions.trim();
  if (instructions.length > AGENT_LIMITS.instructionsMax)
    throw new KodaError('agent.invalid', { params: { instructions: 'instructionsLong' } });
  const chosen = isId('prv', form.providerId) && form.modelId.length > 0;
  return {
    role,
    description: form.description,
    mascot: mascot.data,
    providerId: chosen ? form.providerId : null,
    modelId: chosen ? form.modelId : null,
    effort: form.effort,
    instructions,
    tools: form.tools,
    librarySkills: [],
  };
}

/** A stored agent's values as a template (§5.8). */
export function valuesFromAgent(ctx: AgentsContext, agentId: string): TemplateValues {
  const row = requireAgent(ctx, agentId);
  return {
    sourceAgentId: row.id,
    role: row.role,
    description: row.description,
    mascot: mascotOf(row),
    providerId: row.provider_id,
    modelId: row.model_id,
    effort: row.effort,
    instructions: ctx.store.version(row.id, row.instructions_version)?.text ?? '',
    tools: ctx.grants.list(row.id),
    librarySkills: ctx.skills.enabledLibrarySkills(row.id),
  };
}
