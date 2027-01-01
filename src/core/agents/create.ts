import type * as z from 'zod';
import {
  MascotSpecSchema,
  validateForm,
  type AgentValidationContext,
  type CreationForm,
  type StepErrors,
} from '@koda/contracts/entities/agent';
import { permissionModeRank, type PermissionMode } from '@koda/contracts/entities/common';
import { isId } from '@koda/contracts/ids';
import type { CreateInputSchema, ValidateInputSchema } from '@koda/contracts/rpc/agents';
import { KodaError } from '../kernel';
import {
  assertRoomForAgents,
  ensureOutputDir,
  otherAgentDirs,
  takenNames,
  type AgentsContext,
} from './context';
import { draftOwner } from './drafts';
import { agentsRoot, pickOutputDir } from './folders';
import { refuseWiderWhileLocked, signNewAgents } from './covered';
import { defaultPermissions, insertAgent, type NewAgent } from './insert';
import type { CallContext } from './ports';
import { insertTemplate, liveTemplate, valuesFromForm } from './templates';
import { agentOf } from './view';

/** `agents.validate` and `agents.create` (L10 §5.1, §5.2). */

export function validationContext(ctx: AgentsContext, ignoreId?: string): AgentValidationContext {
  const out: AgentValidationContext = { takenNames: takenNames(ctx, ignoreId) };
  if (ctx.catalog.isModelAvailable) out.isModelAvailable = ctx.catalog.isModelAvailable;
  if (ctx.grants.isKnownIntegration) out.isKnownIntegration = ctx.grants.isKnownIntegration;
  return out;
}

export function validate(ctx: AgentsContext, input: z.output<typeof ValidateInputSchema>) {
  return { errors: validateForm(input.step, input.form, validationContext(ctx, input.ignoreId)) };
}

/**
 * §5.1 for a create: `agent.name_taken` when the name is the only problem, else `agent.invalid`
 * with the `StepErrors` as params. A provider that is not a connection id is `modelUnavailable`.
 */
export function assertCreatable(ctx: AgentsContext, form: CreationForm): void {
  const errors: StepErrors = validateForm('all', form, validationContext(ctx));
  if (!errors.modelId && !isId('prv', form.providerId)) errors.modelId = 'modelUnavailable';
  const fields = Object.keys(errors);
  if (fields.length === 0) return;
  if (fields.length === 1 && errors.name === 'nameTaken') throw new KodaError('agent.name_taken');
  throw new KodaError('agent.invalid', { params: errors });
}

/**
 * §5.2 permissions: a desktop form may set them; any other principal gets the defaults (widening
 * is local-only, §3.2).
 */
function permissionsFor(
  ctx: AgentsContext,
  form: CreationForm,
  local: boolean,
  modeCap?: PermissionMode,
): NewAgent['permissions'] {
  if (!local || !form.permissions) {
    const usual = defaultPermissions(ctx);
    const narrower = modeCap && permissionModeRank(modeCap) < permissionModeRank(usual.mode);
    return narrower ? { ...usual, mode: modeCap } : usual;
  }
  const p = form.permissions;
  return {
    mode: p.mode,
    send: p.canSendMessages,
    spend: p.canSpendMoney,
    delete: p.canDeleteFiles,
    publish: p.canPublish,
    audience: p.audience,
  };
}

export async function create(
  ctx: AgentsContext,
  input: z.output<typeof CreateInputSchema>,
  call: CallContext,
) {
  // A replay with the same `idempotencyKey` is answered by the API's durable store (L01 §5.10).
  const { form } = input;
  assertCreatable(ctx, form);
  assertRoomForAgents(ctx);
  const local = call.principal === 'local-desktop';
  const root = await agentsRoot(ctx.folders);
  const template = input.saveAsTemplate ? valuesFromForm(form) : null;
  const permissions = permissionsFor(ctx, form, local, call.modeCap);
  refuseWiderWhileLocked(ctx, permissions);

  if (form.knowledge.length && !ctx.knowledge) throw new KodaError('rpc.invalid_input');
  const prepared = await ctx.knowledge?.prepare(form.knowledge, call);
  const reserved = ctx.ids.next('agt');
  const tools = local ? form.tools : form.tools.map((g) => ({ ...g, access: 'off' as const }));
  const insert = async () => {
    const batch = ctx.grants.plan(reserved, tools, call.principal);
    await batch.prepare(false);
    return ctx.db.write((tx) => {
      // Under the write lock (the root was awaited): limits, the name index and other folders.
      assertRoomForAgents(ctx);
      refuseWiderWhileLocked(ctx, permissions);
      if (form.templateId) liveTemplate(ctx, form.templateId);
      const outputDir = pickOutputDir(ctx.folders, root, form.name, otherAgentDirs(ctx));
      const id = insertAgent(
        ctx,
        tx,
        {
          name: form.name,
          role: form.role,
          description: form.description,
          mascot: MascotSpecSchema.parse(form.mascot),
          providerId: form.providerId,
          modelId: form.modelId,
          effort: form.effort,
          instructions: form.instructions.trim(),
          author: form.templateId ? 'template' : 'user',
          outputDir,
          origin: form.templateId ? 'template' : 'created',
          originRef: form.templateId,
          permissions,
        },
        call.principal,
        reserved,
      );
      batch.apply(tx, null);
      ctx.skills.createMany(tx, id, form.skills, {
        principal: call.principal,
        templateId: form.templateId,
      });
      ctx.skills.setDisabled(tx, id, form.disabledSkills);
      prepared?.bind(tx, id);
      if (template && input.saveAsTemplate)
        insertTemplate(
          ctx,
          tx,
          input.saveAsTemplate.name,
          { ...template, sourceAgentId: id, librarySkills: ctx.skills.enabledLibrarySkills(id) },
          call.principal,
        );
      if (input.draftId) {
        ctx.db.conn
          .prepare('delete from agent_drafts where id = ? and client_id = ?')
          .run(input.draftId, draftOwner(call));
      }
      return { id, outputDir, changeSeq: ctx.feed.head() };
    });
  };
  let result;
  try {
    result = await insert();
  } finally {
    if (prepared) await prepared.dispose();
  }
  await signNewAgents(ctx, [result.id]);
  ensureOutputDir(ctx, ctx.covered?.storage(result.id).outputDir ?? result.outputDir, result.id);
  const row = ctx.store.get(result.id);
  if (!row) throw new KodaError('agent.not_found');
  return { value: agentOf(row, ctx.views), changeSeq: result.changeSeq };
}
