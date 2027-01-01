import { commitAgent } from '../connections/accounts';
import { stageKnowledgeCopy } from '../context/library';
import { stageCollections } from '../context/new-agent';
import type { Agent, AgentDraft, CreationForm } from '@koda/contracts/entities/agent';
import { fail, optionalKey, record, result, str } from '../kernel';
import { newAgent } from '../seed';
import { insertTemplate, templateValuesFromForm } from './agent-templates';
import { validateForm } from './agent-validate';
import { freshSeed, uniqueName } from './names';
import type { MockContext, MockHandlers } from './types';

/** `agents.validate`, the creation draft, `agents.create` and `agents.duplicate` (L10 §4.2, §5.1–§5.3). */

const WORKSPACE_ACTIVE_MAX = 200;
const isPrv = (value: unknown) =>
  typeof value === 'string' && /^prv_[0-9A-HJKMNP-TV-Z]{26}$/.test(value);

const takenNames = (ctx: MockContext, ignoreId?: string) =>
  ctx.state.agents.filter((agent) => agent.id !== ignoreId).map((agent) => agent.name);

/** Folder slug of a name (`Data Bot` → `data-bot`), as the Core's `slugOf`. */
function slugOf(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
  return slug || 'agent';
}

/** `<workspace>/agents/<slug>`, numbered past the folders other agents own (L10 §5.2). */
export function outputDir(ctx: MockContext, name: string): string {
  const root = String(ctx.state.setting('workspaceFolder'));
  const base = `${root}/agents/${slugOf(name)}`;
  const owned = new Set(ctx.state.agents.map((agent) => agent.storage.outputDir));
  let candidate = base;
  for (let n = 2; owned.has(candidate); n += 1) candidate = `${base}-${n}`;
  return candidate;
}

export function assertRoom(ctx: MockContext): void {
  const active = ctx.state.agents.filter((agent) => agent.state !== 'archived').length;
  if (active >= WORKSPACE_ACTIVE_MAX) fail('agent.limit_reached');
}

/** §5.1 for a create: `agent.name_taken` alone, else `agent.invalid`. */
function assertCreatable(ctx: MockContext, form: Record<string, unknown>): void {
  const errors = validateForm('all', form, takenNames(ctx));
  if (!errors.modelId && !isPrv(form.providerId)) errors.modelId = 'modelUnavailable';
  const fields = Object.keys(errors);
  if (fields.length === 0) return;
  if (fields.length === 1 && errors.name === 'nameTaken') fail('agent.name_taken');
  fail('agent.invalid', fields.join(','));
}

function create(input: Record<string, unknown>, ctx: MockContext) {
  const form = record(input.form);
  assertCreatable(ctx, form);
  assertRoom(ctx);
  const name = str(form, 'name').trim().normalize('NFC');
  const id = ctx.kernel.newId('agt');
  const permissions = record(form.permissions);
  const base = newAgent(id, ctx.kernel.iso());
  const agent: Agent = {
    ...base,
    name,
    role: str(form, 'role').trim(),
    description: str(form, 'description'),
    mascot: structuredClone(form.mascot) as Agent['mascot'],
    providerId: form.providerId as Agent['providerId'],
    modelId: str(form, 'modelId'),
    modelStatus: 'unknown',
    effort: str(form, 'effort') as Agent['effort'],
    instructions: str(form, 'instructions').trim(),
    tools: structuredClone(form.tools) as Agent['tools'],
    disabledSkills: structuredClone(form.disabledSkills) as string[],
    permissions:
      form.permissions === undefined
        ? base.permissions
        : { ...base.permissions, ...(permissions as Partial<Agent['permissions']>) },
    storage: { ...base.storage, outputDir: outputDir(ctx, name) },
  };
  const commitCollections = stageCollections(ctx, agent, form as unknown as CreationForm);
  commitAgent(ctx, agent, agent.tools);
  commitCollections();
  ctx.state.versions.set(id, [
    {
      version: 1,
      author: form.templateId ? 'template' : 'user',
      createdAt: base.createdAt,
      text: agent.instructions,
    },
  ]);
  const saveAs = input.saveAsTemplate === undefined ? undefined : record(input.saveAsTemplate);
  if (saveAs) insertTemplate(ctx, str(saveAs, 'name'), templateValuesFromForm(form));
  if (typeof input.draftId === 'string' && ctx.state.draft?.id === input.draftId)
    ctx.state.draft = null;
  return result(ctx.state.agent(id), ctx.kernel.head);
}

function duplicate(input: Record<string, unknown>, ctx: MockContext) {
  const source = ctx.state.agent(str(input, 'id'));
  const taken = takenNames(ctx);
  const name =
    typeof input.name === 'string'
      ? input.name.trim()
      : uniqueName(source.name, taken, { first: ' copy' });
  if (typeof input.name === 'string' && uniqueName(input.name, taken) !== name)
    fail('agent.name_taken');
  assertRoom(ctx);
  const id = ctx.kernel.newId('agt');
  const at = ctx.kernel.iso();
  const copy: Agent = {
    ...structuredClone(source),
    id,
    rev: 1,
    state: 'active',
    name,
    mascot: { ...source.mascot, seed: freshSeed(source.mascot.seed, ctx.kernel.now()) },
    mood: 'idle',
    activity: null,
    instructionsVersion: 1,
    recentActivity: [],
    workingCount: 0,
    contextUsage: null,
    storage: { ...source.storage, outputDir: outputDir(ctx, name), extraDirs: [], usedBytes: null },
    createdAt: at,
    updatedAt: at,
  };
  const commitKnowledge = stageKnowledgeCopy(ctx.state, source.id, copy.id);
  commitAgent(ctx, copy, copy.tools, source.id);
  commitKnowledge();
  return result(ctx.state.agent(id), ctx.kernel.head);
}

export const agentCreateHandlers: MockHandlers = {
  'agents.validate': (input, ctx) => ({
    errors: validateForm(
      str(input, 'step'),
      record(input.form),
      takenNames(ctx, typeof input.ignoreId === 'string' ? input.ignoreId : undefined),
    ),
  }),
  'agents.draft': (_input, ctx) => ctx.state.draft,
  // Drafts publish no topic (no feed row), like the Core.
  'agents.saveDraft': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'agents.saveDraft', () => {
      const id = ctx.state.draft?.id ?? ctx.kernel.newId('drf');
      const draft: AgentDraft = {
        id: id as AgentDraft['id'],
        step: str(input, 'step') as AgentDraft['step'],
        form: structuredClone(input.form) as AgentDraft['form'],
      };
      ctx.state.draft = draft;
      return result({ id: draft.id }, ctx.kernel.head);
    }),
  'agents.discardDraft': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'agents.discardDraft', () => {
      if (ctx.state.draft?.id === str(input, 'id')) ctx.state.draft = null;
      return result({ ok: true }, ctx.kernel.head);
    }),
  'agents.create': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'agents.create', () => create(input, ctx)),
  'agents.duplicate': (input, ctx) =>
    ctx.kernel.once(optionalKey(input), 'agents.duplicate', () => duplicate(input, ctx)),
};
