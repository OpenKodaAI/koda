import type { AgentTemplate } from '@koda/contracts/entities/agent';
import { fail, optionalKey, record, result, str } from '../kernel';
import type { MockTemplate } from '../state';
import { nameKey, TEMPLATE_NAME_MAX, uniqueName } from './names';
import type { MockContext, MockHandlers } from './types';

/**
 * Agent templates (L10 §2 `agent_templates`, §5.8): save from an agent or a creation form, rename,
 * soft delete and restore within 24 h. Topic `templates`, like the Core.
 */

const RESTORE_WINDOW_MS = 24 * 60 * 60 * 1000;
const TEMPLATES_MAX = 200;

const isPrv = (value: unknown): value is string =>
  typeof value === 'string' && /^prv_[0-9A-HJKMNP-TV-Z]{26}$/.test(value);

function purge(ctx: MockContext): void {
  const cutoff = ctx.kernel.now() - RESTORE_WINDOW_MS;
  ctx.state.templates = ctx.state.templates.filter(
    (row) => row.deletedAt === null || row.deletedAt >= cutoff,
  );
}

const live = (ctx: MockContext) => ctx.state.templates.filter((row) => row.deletedAt === null);

function view({ deletedAt: _deletedAt, ...template }: MockTemplate): AgentTemplate {
  return template;
}

function liveTemplate(ctx: MockContext, id: string): MockTemplate {
  const row = ctx.state.templates.find((candidate) => candidate.id === id);
  if (!row || row.deletedAt !== null) fail('template.not_found', id);
  return row;
}

function checkName(name: string): string {
  const trimmed = name.trim().normalize('NFC');
  if (trimmed.length < 1 || trimmed.length > TEMPLATE_NAME_MAX) fail('rpc.invalid_input', 'name');
  return trimmed;
}

type Values = Omit<AgentTemplate, 'id' | 'name' | 'savedAt'>;

/** A creation form's values (`valuesFromForm`): the model only when a connection is chosen. */
function fromForm(form: Record<string, unknown>): Values {
  const chosen = isPrv(form.providerId) && typeof form.modelId === 'string' && form.modelId !== '';
  const skills = Array.isArray(form.skills) ? form.skills.map(record) : [];
  return {
    role: str(form, 'role').trim(),
    description: str(form, 'description'),
    mascot: structuredClone(form.mascot) as AgentTemplate['mascot'],
    // The web mock keeps the form's own skills by name; the Core snapshots them from L12 (M4).
    skills: skills.map((skill) => str(skill, 'name')),
    skillSnapshots: [],
    providerId: chosen ? (form.providerId as AgentTemplate['providerId']) : null,
    modelId: chosen ? str(form, 'modelId') : null,
    effort: str(form, 'effort') as AgentTemplate['effort'],
    instructions: str(form, 'instructions').trim(),
    tools: structuredClone(form.tools) as AgentTemplate['tools'],
  };
}

function fromAgent(ctx: MockContext, id: string): Values {
  const agent = ctx.state.agent(id);
  return {
    role: agent.role,
    description: agent.description,
    mascot: structuredClone(agent.mascot),
    skills: [],
    skillSnapshots: [],
    providerId: agent.providerId,
    modelId: agent.modelId,
    effort: agent.effort,
    instructions: agent.instructions,
    tools: structuredClone(agent.tools),
  };
}

/** Inserts a template (a taken name gets ` 2`, ` 3`…) and returns it with its changeSeq. */
export function insertTemplate(ctx: MockContext, name: string, values: Values) {
  purge(ctx);
  if (live(ctx).length >= TEMPLATES_MAX) fail('template.limit_reached');
  const unique = uniqueName(
    checkName(name),
    live(ctx).map((row) => row.name),
    { max: TEMPLATE_NAME_MAX },
  );
  const row: MockTemplate = {
    ...values,
    id: ctx.kernel.newId('tpl'),
    name: unique,
    savedAt: ctx.kernel.iso(),
    deletedAt: null,
  };
  ctx.state.templates = [row, ...ctx.state.templates];
  return result(view(row), ctx.kernel.change('templates', row.id));
}

export { fromForm as templateValuesFromForm };

export const agentTemplateHandlers: MockHandlers = {
  'agents.templates': (_input, ctx) => {
    purge(ctx);
    return live(ctx)
      .sort((a, b) => b.savedAt.localeCompare(a.savedAt) || b.id.localeCompare(a.id))
      .slice(0, TEMPLATES_MAX)
      .map(view);
  },
  'agents.saveTemplate': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'agents.saveTemplate', () => {
      const source = record(input.source);
      const values =
        typeof source.agentId === 'string'
          ? fromAgent(ctx, source.agentId)
          : fromForm(record(source.form));
      return insertTemplate(ctx, str(input, 'name'), values);
    }),
  'agents.renameTemplate': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'agents.renameTemplate', () => {
      const row = liveTemplate(ctx, str(input, 'id'));
      const name = checkName(str(input, 'name'));
      const taken = live(ctx).some(
        (other) => other.id !== row.id && nameKey(other.name) === nameKey(name),
      );
      if (taken) fail('template.name_taken');
      row.name = name;
      return result(view(row), ctx.kernel.change('templates', row.id));
    }),
  'agents.deleteTemplate': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'agents.deleteTemplate', () => {
      const row = liveTemplate(ctx, str(input, 'id'));
      row.deletedAt = ctx.kernel.now();
      return result({ ok: true }, ctx.kernel.change('templates', row.id, 'delete'));
    }),
  'agents.restoreTemplate': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'agents.restoreTemplate', () => {
      purge(ctx);
      const id = str(input, 'id');
      const row = ctx.state.templates.find((candidate) => candidate.id === id);
      if (!row || row.deletedAt === null) fail('template.not_found', id);
      row.name = uniqueName(
        row.name,
        live(ctx).map((other) => other.name),
        { max: TEMPLATE_NAME_MAX },
      );
      row.deletedAt = null;
      return result({ ok: true }, ctx.kernel.change('templates', row.id));
    }),
};
