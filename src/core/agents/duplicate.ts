import { PermissionModeSchema } from '@koda/contracts/entities/common';
import { KodaError } from '../kernel';
import {
  assertRoomForAgents,
  ensureOutputDir,
  otherAgentDirs,
  requireAgent,
  takenNames,
  type AgentsContext,
} from './context';
import { agentsRoot, pickOutputDir } from './folders';
import { refuseWiderWhileLocked, signNewAgents } from './covered';
import { insertAgent } from './insert';
import { copyRoutines } from './import-routines';
import { freshSeed, uniqueName } from './names';
import type { CallContext } from './ports';
import { agentOf, mascotOf } from './view';

function duplicateSource(ctx: AgentsContext, id: string) {
  const original = requireAgent(ctx, id);
  refuseWiderWhileLocked(ctx, {
    mode: original.perm_mode,
    send: original.perm_send === 1,
    spend: original.perm_spend === 1,
    delete: original.perm_delete === 1,
    publish: original.perm_publish === 1,
    audience: original.perm_audience,
  });
  return original;
}

/**
 * `agents.duplicate` (L10 §5.3), M1 part: identity (`<name> copy`, fresh mascot seed), brain, the
 * current instructions as version 1, tool grants and own skills (through their ports),
 * permissions, limits, `disabledSkills`, storage settings with a new default output folder (extra
 * folders are not copied: two agents never share a folder, §5.5).
 * The agent's own daily limit is copied in this transaction. Memory, artifacts, activity,
 * conversations and tasks are not copied. Knowledge rows are copied in this write.
 */
export async function duplicate(
  ctx: AgentsContext,
  input: { id: string; name?: string | undefined },
  call: CallContext,
) {
  const pickName = (sourceName: string) => {
    const taken = takenNames(ctx);
    if (input.name === undefined) return uniqueName(sourceName, taken, { first: ' copy' });
    if (uniqueName(input.name, taken) !== input.name.trim())
      throw new KodaError('agent.name_taken');
    return input.name;
  };
  pickName(duplicateSource(ctx, input.id).name);
  assertRoomForAgents(ctx);
  const root = await agentsRoot(ctx.folders);
  const reserved = ctx.ids.next('agt');
  const batch = ctx.grants.plan(reserved, ctx.grants.list(input.id), call.principal, input.id);
  const copyBudget = await ctx.budgets.copyAgentDay(input.id, batch);

  const result = ctx.db.write((tx) => {
    // The folder lookup and signature reservation can yield to another edit or a vault lock.
    const source = duplicateSource(ctx, input.id);
    if (ctx.covered?.unlocked()) ctx.covered.assertVerified(input.id);
    const name = pickName(source.name);
    assertRoomForAgents(ctx);
    const outputDir = pickOutputDir(ctx.folders, root, name, otherAgentDirs(ctx));
    const instructions = ctx.store.version(source.id, source.instructions_version)?.text ?? '';
    const mascot = mascotOf(source);
    const id = insertAgent(
      ctx,
      tx,
      {
        name,
        role: source.role,
        description: source.description,
        mascot: { ...mascot, seed: freshSeed(mascot.seed, ctx.clock.now()) },
        providerId: source.provider_id,
        modelId: source.model_id,
        effort: source.effort,
        instructions,
        author: 'user',
        outputDir,
        origin: 'duplicated',
        originRef: source.id,
        permissions: {
          mode: PermissionModeSchema.parse(source.perm_mode),
          send: source.perm_send === 1,
          spend: source.perm_spend === 1,
          delete: source.perm_delete === 1,
          publish: source.perm_publish === 1,
          audience: source.perm_audience,
        },
        extra: {
          fallback_model_id: source.fallback_model_id,
          fallback_allow_crossing: source.fallback_allow_crossing,
          credential_id: source.credential_id,
          temperature: source.temperature,
          max_output_tokens: source.max_output_tokens,
          compact_policy: source.compact_policy,
          memory_enabled: source.memory_enabled,
          external_memory: source.external_memory,
          external_knowledge: source.external_knowledge,
          external_runtime_acks: source.external_runtime_acks,
          knowledge_auto_inject: source.knowledge_auto_inject,
          browser_profile: source.browser_profile,
          restrict_to_output_dir: source.restrict_to_output_dir,
          storage_limit_bytes: source.storage_limit_bytes,
          task_limit: source.task_limit,
          max_steps_per_run: source.max_steps_per_run,
          max_run_minutes: source.max_run_minutes,
        },
      },
      call.principal,
      reserved,
    );
    copyBudget(id, tx);
    copyRoutines(ctx, tx, source.id, id);
    ctx.routines?.copy(tx, source.id, id, call.principal);
    ctx.skills.copy(tx, source.id, id, call.principal);
    ctx.knowledge?.copyItems(tx, source.id, id);
    ctx.skills.setDisabled(tx, id, ctx.skills.disabledSkills(source.id));
    return { id, outputDir, changeSeq: ctx.feed.head() };
  });
  await signNewAgents(ctx, [result.id]);
  ensureOutputDir(ctx, ctx.covered?.storage(result.id).outputDir ?? result.outputDir, result.id);
  return { value: agentOf(requireAgent(ctx, result.id), ctx.views), changeSeq: result.changeSeq };
}
