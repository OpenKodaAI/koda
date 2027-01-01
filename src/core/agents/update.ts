import type * as z from 'zod';
import { splitModelId } from '@koda/contracts/entities/model';
import {
  agentNameKey,
  normalizeAgentName,
  validatePatch,
  type AgentPatch,
} from '@koda/contracts/entities/agent';
import { isWideningPatch, type AgentAccessRow } from '@koda/contracts/rpc/agents';
import type { UpdateInputSchema } from '@koda/contracts/rpc/agents';
import type { WriteTx } from '../db';
import { KodaError, isKodaError } from '../kernel';
import {
  agentChange,
  emit,
  isUniqueViolation,
  otherAgentDirs,
  requireAgent,
  type AgentsContext,
} from './context';
import { validationContext } from './create';
import { assertApart, checkDir } from './folders';
import { writeInstructions } from './instructions';
import type { AgentGrantBatch, AgentCoveredWrites, CallContext } from './ports';
import type { AgentColumns, AgentRow } from './store';
import { agentOf, permissionsOf } from './view';

/** `agents.update` (L10 §3.2): one transaction, `db.conflict` on a stale `rev`. */

/** The model fields of a patch, read leniently (the access loader sees the raw input). */
export interface ModelPatch {
  providerId?: unknown;
  modelId?: unknown;
  credentialId?: unknown;
  fallbackModelId?: unknown;
}

function changesModel(row: AgentRow, patch: ModelPatch): boolean {
  const differs = (value: unknown, stored: string | null) =>
    value !== undefined && value !== stored;
  return (
    differs(patch.providerId, row.provider_id) ||
    differs(patch.modelId, row.model_id) ||
    differs(patch.credentialId, row.credential_id)
  );
}

/** The patched value of one model field: the stored one when absent, undefined when malformed. */
function patched(value: unknown, stored: string | null): string | null | undefined {
  if (value === undefined) return stored;
  return typeof value === 'string' || value === null ? value : undefined;
}

/**
 * Whether the patch's model change is a crossing hop (L04 §5.9, §3.2): asked of L04's catalogue.
 * A patch that changes nothing is none. A catalogue that cannot classify a hop (the M1 default),
 * or a field the loader cannot read, counts every real change as crossing (fails closed).
 */
function modelChangeCrosses(
  ctx: AgentsContext,
  row: AgentRow,
  patch: ModelPatch | undefined,
): boolean {
  if (!patch || !changesModel(row, patch)) return false;
  const providerId = patched(patch.providerId, row.provider_id);
  const modelId = patched(patch.modelId, row.model_id);
  const credentialId = patched(patch.credentialId, row.credential_id);
  if (!ctx.catalog.crosses || providerId === undefined || modelId === undefined) return true;
  if (credentialId === undefined) return true;
  return ctx.catalog.crosses(
    { providerId: row.provider_id, modelId: row.model_id, credentialId: row.credential_id },
    { providerId, modelId, credentialId },
  );
}

/**
 * Whether the patch moves the fallback across a §5.9 boundary from the stored one (L04 §7): the
 * stored `fallback_allow_crossing` consent was given for that model. Clearing it or keeping it is
 * none; a malformed id, no stored fallback, or a catalogue that cannot classify counts as crossing.
 * The agent's pinned credential applies on its own connection, as in model-policy's reachability.
 */
function fallbackChangeCrosses(
  ctx: AgentsContext,
  row: AgentRow,
  patch: ModelPatch | undefined,
): boolean {
  const next = patch?.fallbackModelId;
  if (next === undefined || next === null || next === row.fallback_model_id) return false;
  if (typeof next !== 'string' || row.fallback_model_id === null || !ctx.catalog.crosses) {
    return true;
  }
  const choice = (modelId: string) => {
    const connectionId = splitModelId(modelId)?.connectionId;
    if (connectionId === undefined) return undefined;
    const credentialId = connectionId === row.provider_id ? row.credential_id : null;
    return { providerId: connectionId, modelId, credentialId };
  };
  const from = choice(row.fallback_model_id);
  const to = choice(next);
  return !from || !to || ctx.catalog.crosses(from, to);
}

/** The stored row `accessFor` of `agents.update` needs (contract `AgentAccessRow`). */
export function accessRowOf(ctx: AgentsContext, row: AgentRow, patch?: ModelPatch): AgentAccessRow {
  return {
    permissions: permissionsOf(row),
    fallbackAllowCrossing: row.fallback_allow_crossing === 1,
    tools: ctx.grants.list(row.id),
    modelChangeCrosses: modelChangeCrosses(ctx, row, patch),
    fallbackChangeCrosses: fallbackChangeCrosses(ctx, row, patch),
  };
}

const bit = (value: boolean): number => (value ? 1 : 0);

function columnsOf(patch: AgentPatch): AgentColumns {
  const c: AgentColumns = {};
  if (patch.name !== undefined) {
    c.name = normalizeAgentName(patch.name);
    c.name_key = agentNameKey(patch.name);
  }
  if (patch.role !== undefined) c.role = patch.role.trim();
  if (patch.description !== undefined) c.description = patch.description;
  if (patch.mascot) {
    c.mascot_seed = patch.mascot.seed;
    c.mascot_shape = patch.mascot.shape;
    c.mascot_hue = patch.mascot.hue;
    c.mascot_accessory = patch.mascot.accessory;
  }
  if (patch.providerId !== undefined) c.provider_id = patch.providerId;
  if (patch.modelId !== undefined) c.model_id = patch.modelId;
  if (patch.credentialId !== undefined) c.credential_id = patch.credentialId;
  if (patch.effort !== undefined) c.effort = patch.effort;
  if (patch.fallbackModelId !== undefined) c.fallback_model_id = patch.fallbackModelId;
  if (patch.fallbackAllowCrossing !== undefined)
    c.fallback_allow_crossing = bit(patch.fallbackAllowCrossing);
  if (patch.temperature !== undefined) c.temperature = patch.temperature;
  if (patch.maxOutputTokens !== undefined) c.max_output_tokens = patch.maxOutputTokens;
  if (patch.autoCompact !== undefined) c.compact_policy = patch.autoCompact;
  if (patch.memoryEnabled !== undefined) c.memory_enabled = bit(patch.memoryEnabled);
  if (patch.knowledgeAutoInject !== undefined)
    c.knowledge_auto_inject = bit(patch.knowledgeAutoInject);
  if (patch.externalRuntimeAcks !== undefined)
    c.external_runtime_acks = JSON.stringify(patch.externalRuntimeAcks);
  const p = patch.permissions ?? {};
  if (p.mode !== undefined) c.perm_mode = p.mode;
  if (p.canSendMessages !== undefined) c.perm_send = bit(p.canSendMessages);
  if (p.canSpendMoney !== undefined) c.perm_spend = bit(p.canSpendMoney);
  if (p.canDeleteFiles !== undefined) c.perm_delete = bit(p.canDeleteFiles);
  if (p.canPublish !== undefined) c.perm_publish = bit(p.canPublish);
  if (p.audience !== undefined) c.perm_audience = p.audience;
  if (p.browserProfile !== undefined) c.browser_profile = p.browserProfile;
  if (p.externalMemory !== undefined) c.external_memory = p.externalMemory;
  if (p.externalKnowledge !== undefined) c.external_knowledge = bit(p.externalKnowledge);
  const s = patch.storage ?? {};
  if (s.limitBytes !== undefined) c.storage_limit_bytes = s.limitBytes;
  if (s.restrictToOutputDir !== undefined) c.restrict_to_output_dir = bit(s.restrictToOutputDir);
  const l = patch.limits ?? {};
  if (l.taskLimit !== undefined) c.task_limit = l.taskLimit;
  if (l.maxSteps !== undefined) c.max_steps_per_run = l.maxSteps;
  if (l.maxRunMinutes !== undefined) c.max_run_minutes = l.maxRunMinutes;
  return c;
}

/** §5.5 checks of the patched folders; returns their stored forms. */
async function checkFolders(ctx: AgentsContext, id: string, patch: AgentPatch) {
  const others = otherAgentDirs(ctx, id);
  const storage = patch.storage ?? {};
  const outputDir =
    storage.outputDir === undefined
      ? undefined
      : await checkDir(
          ctx.folders,
          { path: storage.outputDir, access: 'write', field: 'outputDir' },
          others,
        );
  let extraDirs: { path: string; access: 'read' | 'write' }[] | undefined;
  if (storage.extraDirs) {
    extraDirs = [];
    for (const dir of storage.extraDirs) {
      const path = await checkDir(ctx.folders, { ...dir, field: 'extraDirs' }, others);
      if (!extraDirs.some((d) => d.path === path)) extraDirs.push({ path, access: dir.access });
    }
  }
  return { outputDir, extraDirs };
}

export async function update(
  ctx: AgentsContext,
  input: z.output<typeof UpdateInputSchema>,
  call: CallContext,
) {
  const { id, patch } = input;
  const stored = requireAgent(ctx, id);
  if (stored.rev !== input.rev) throw new KodaError('db.conflict');
  if (
    call.principal !== 'local-desktop' &&
    isWideningPatch(patch, accessRowOf(ctx, stored, patch))
  ) {
    throw new KodaError('rpc.forbidden', { params: { reason: 'local_only' } });
  }
  const errors = validatePatch(
    patch,
    {
      providerId: stored.provider_id,
      modelId: stored.model_id,
      fallbackModelId: stored.fallback_model_id,
    },
    validationContext(ctx, id),
  );
  const fields = Object.keys(errors);
  if (fields.length === 1 && errors.name === 'nameTaken') throw new KodaError('agent.name_taken');
  if (fields.length > 0) throw new KodaError('agent.invalid', { params: errors });
  const folders = await checkFolders(ctx, id, patch);
  const batch = patch.tools ? ctx.grants.plan(id, patch.tools, call.principal) : undefined;
  const covered = await coveredPlan(
    ctx,
    stored,
    patch,
    folders.extraDirs,
    folders.outputDir,
    batch,
  );
  if (covered.kind === 'none') await batch?.prepare(false);

  const changeSeq = ctx.db.write((tx) => {
    // Re-read under the write lock: the folder checks above awaited.
    const row = requireAgent(ctx, id);
    if (row.rev !== input.rev) throw new KodaError('db.conflict');
    if (covered.kind === 'signed') covered.port.assertVerified(id);
    const columns = prepareColumns(ctx, id, patch, folders, covered);
    if (patch.instructions !== undefined) {
      columns.instructions_version = writeInstructions(
        ctx,
        tx,
        row,
        patch.instructions.trim(),
        'user',
        call.principal,
      );
    }
    batch?.apply(tx, null);
    if (patch.disabledSkills) ctx.skills.setDisabled(tx, id, patch.disabledSkills);
    columns.rev = row.rev + 1;
    columns.updated_at = ctx.clock.now();
    saveChanges(ctx, tx, row, columns, folders, covered, call);
    emit(ctx, tx, 'agent.updated', call.principal, { agentId: id, fields: Object.keys(patch) });
    return ctx.feed.append(tx, [agentChange(id)]);
  });
  return { value: agentOf(requireAgent(ctx, id), ctx.views), changeSeq };
}

type CheckedFolders = Awaited<ReturnType<typeof checkFolders>>;

function prepareColumns(
  ctx: AgentsContext,
  id: string,
  patch: AgentPatch,
  folders: CheckedFolders,
  covered: CoveredPlan,
) {
  // The folder checks awaited: another agent may have taken an overlapping folder since.
  const others = otherAgentDirs(ctx, id);
  if (folders.outputDir !== undefined) {
    assertApart(ctx.folders, folders.outputDir, others, 'outputDir');
  }
  for (const dir of folders.extraDirs ?? [])
    assertApart(ctx.folders, dir.path, others, 'extraDirs');
  const columns = columnsOf(patch);
  if (folders.outputDir !== undefined) columns.output_dir = folders.outputDir;
  // Extra folders are covered (`agents.extra_dirs`, adv-m3 tools #13): while locked a narrowing
  // goes to the overlay like any covered column and the rows stay as signed.
  const dirsInOverlay = covered.kind === 'overlay' && covered.columns.includes('extra_dirs');
  if (folders.extraDirs && !dirsInOverlay) {
    ctx.store.replaceExtraDirs(id, folders.extraDirs, ctx.clock.now());
  }
  return columns;
}

function saveChanges(
  ctx: AgentsContext,
  tx: WriteTx,
  row: AgentRow,
  columns: AgentColumns,
  folders: CheckedFolders,
  covered: CoveredPlan,
  call: CallContext,
) {
  const { id } = row;
  if (covered.kind === 'overlay') {
    // Locked vault: the narrowing goes to the overlay, the signed row is left as it is.
    const narrowed: Record<string, unknown> = {};
    for (const column of covered.columns) {
      if (column === 'extra_dirs') {
        narrowed[column] = dirsJson(folders.extraDirs ?? []);
        continue;
      }
      narrowed[column] = columns[column as keyof typeof columns];
      delete columns[column as keyof typeof columns];
    }
    covered.port.narrow(tx, id, narrowed, call.principal);
  }
  try {
    ctx.store.update(id, columns);
  } catch (error) {
    if (isUniqueViolation(error)) throw new KodaError('agent.name_taken');
    throw error;
  }
  if (columns.name !== undefined && columns.name !== row.name)
    ctx.conversations.renamed(tx, { id, from: row.name, to: columns.name });
  if (covered.kind === 'signed') covered.port.sign(tx, id, covered.ticket);
  refreshStorage(ctx, tx, row, columns);
}

function refreshStorage(ctx: AgentsContext, tx: WriteTx, row: AgentRow, columns: AgentColumns) {
  const { id } = row;
  if (columns.output_dir !== undefined && columns.output_dir !== row.output_dir) {
    ctx.accounting?.invalidate(tx, id);
    tx.afterCommit(() => ctx.artifacts?.outputChanged?.(id));
  }
  if (
    columns.storage_limit_bytes !== undefined &&
    columns.storage_limit_bytes !== row.storage_limit_bytes
  )
    ctx.accounting?.onLimitChanged(tx, id);
}

type CoveredPlan =
  | { kind: 'none' }
  | { kind: 'signed'; port: AgentCoveredWrites; ticket: unknown }
  | { kind: 'overlay'; port: AgentCoveredWrites; columns: string[] };

/**
 * L03 §5.14 for a patch that changes covered columns (`perm_*`, `external_*`, fallback consent):
 * signed in the update's transaction while the vault is unlocked; while it is locked a narrowing
 * goes to the overlay and a widening fails `vault.locked` (nothing unsigned may widen).
 */
/** `agents.extra_dirs` as M reads it: `[{ path, access }]` ordered by path. */
function dirsJson(dirs: readonly { path: string; access: string }[]): string {
  return JSON.stringify(
    [...dirs]
      .map((d) => ({ path: d.path, access: d.access }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
  );
}

/** True when `next` grants a folder or a write access `current` does not (adv-m3 tools #13). */
function widensDirs(
  current: readonly { path: string; access: string }[],
  next: readonly { path: string; access: string }[],
): boolean {
  const had = new Map(current.map((d) => [d.path, d.access]));
  return next.some(
    (d) => !had.has(d.path) || (d.access === 'write' && had.get(d.path) !== 'write'),
  );
}

async function coveredPlan(
  ctx: AgentsContext,
  stored: AgentRow,
  patch: AgentPatch,
  extraDirs?: readonly { path: string; access: string }[],
  outputDir?: string,
  batch?: AgentGrantBatch,
): Promise<CoveredPlan> {
  const port = ctx.covered;
  if (!port) return { kind: 'none' };
  const columns = Object.keys(columnsOf(patch)).filter((c) => port.columns.includes(c));
  if (extraDirs !== undefined && port.columns.includes('extra_dirs')) columns.push('extra_dirs');
  if (outputDir !== undefined && outputDir !== stored.output_dir) columns.push('output_dir');
  if (columns.length === 0) return { kind: 'none' };
  const signed = await preparePolicy(port, stored.id, columns, batch);
  if (signed) return signed;
  checkLockedPermissions(ctx, patch, stored);
  checkLockedFolders(port, stored, columns, patch, extraDirs);
  return { kind: 'overlay', port, columns };
}
async function preparePolicy(
  port: AgentCoveredWrites,
  id: string,
  columns: string[],
  batch?: AgentGrantBatch,
): Promise<CoveredPlan | undefined> {
  if (port.unlocked()) {
    port.assertVerified(id);
    try {
      return {
        kind: 'signed',
        port,
        ticket: batch?.changes.length ? await batch.prepare(true) : await port.prepare([id]),
      };
    } catch (error) {
      if (!(isKodaError(error) && error.code === 'vault.locked')) throw error;
    }
  } else if (!port.locked() && !columns.includes('output_dir')) {
    return { kind: 'none' };
  }
  return undefined;
}
function checkLockedPermissions(ctx: AgentsContext, patch: AgentPatch, stored: AgentRow) {
  const coveredOnly: AgentPatch = {
    ...(patch.permissions ? { permissions: patch.permissions } : {}),
    ...(patch.fallbackAllowCrossing !== undefined
      ? { fallbackAllowCrossing: patch.fallbackAllowCrossing }
      : {}),
    ...(patch.externalRuntimeAcks ? { externalRuntimeAcks: patch.externalRuntimeAcks } : {}),
  };
  if (isWideningPatch(coveredOnly, accessRowOf(ctx, stored, coveredOnly))) {
    throw new KodaError('vault.locked');
  }
}
function checkLockedFolders(
  port: AgentCoveredWrites,
  stored: AgentRow,
  columns: string[],
  patch: AgentPatch,
  extraDirs?: readonly { path: string; access: string }[],
) {
  const lifted =
    columns.includes('restrict_to_output_dir') &&
    patch.storage?.restrictToOutputDir === false &&
    port.storage(stored.id).restrictToOutputDir;
  if (
    columns.includes('output_dir') ||
    lifted ||
    (extraDirs !== undefined && widensDirs(port.storage(stored.id).extraDirs, extraDirs))
  ) {
    throw new KodaError('vault.locked');
  }
}

/** `agents.restoreInstructions`: the chosen version's text becomes the newest version. */
export function restoreInstructions(
  ctx: AgentsContext,
  input: { id: string; version: number },
  call: CallContext,
) {
  const changeSeq = ctx.db.write((tx) => {
    const row = requireAgent(ctx, input.id);
    const source = ctx.store.version(input.id, input.version);
    if (!source) throw new KodaError('agent.version_not_found');
    const version = writeInstructions(ctx, tx, row, source.text, 'user', call.principal);
    if (version === row.instructions_version) return ctx.feed.head();
    ctx.store.update(row.id, {
      instructions_version: version,
      rev: row.rev + 1,
      updated_at: ctx.clock.now(),
    });
    emit(ctx, tx, 'agent.updated', call.principal, {
      agentId: row.id,
      fields: ['instructions'],
    });
    return ctx.feed.append(tx, [agentChange(row.id)]);
  });
  return { value: agentOf(requireAgent(ctx, input.id), ctx.views), changeSeq };
}
