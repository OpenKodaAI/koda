import { agentNameKey, normalizeAgentName, type MascotSpec } from '@koda/contracts/entities/agent';
import type { PermissionMode } from '@koda/contracts/entities/common';
import type { Principal } from '@koda/contracts/principal';
import type { WriteTx } from '../db';
import { KodaError } from '../kernel';
import {
  agentChange,
  claimLeadIfNone,
  emit,
  isUniqueViolation,
  type AgentsContext,
} from './context';
import { firstInstructions } from './instructions';
import type { AgentColumns, AgentInsert, VersionRow } from './store';

/** One new agent row with its first instruction version (L10 §5.2, §5.3, §5.10). */
export interface NewAgent {
  name: string;
  role: string;
  description: string;
  mascot: MascotSpec;
  providerId: string | null;
  modelId: string | null;
  effort: string;
  instructions: string;
  author: VersionRow['author'];
  outputDir: string;
  origin: 'created' | 'duplicated' | 'template' | 'starter' | 'imported';
  originRef: string | null;
  permissions: {
    mode: PermissionMode;
    send: boolean;
    spend: boolean;
    delete: boolean;
    publish: boolean;
    audience: string;
  };
  /** Further columns (duplicate copies brain, limits and storage settings). */
  extra?: AgentColumns;
}

const bit = (value: boolean): number => (value ? 1 : 0);

/** §5.2 permission defaults: the Settings mode, every flag off, audience `only-me`. */
export function defaultPermissions(ctx: AgentsContext): NewAgent['permissions'] {
  return {
    mode: ctx.settings.permissionMode(),
    send: false,
    spend: false,
    delete: false,
    publish: false,
    audience: 'only-me',
  };
}

/**
 * Inserts the agent inside `tx`, claims the lead when none is set (§5.11), emits `agent.created`
 * and appends its change-feed row. A taken name fails `agent.name_taken`. Returns the new id.
 * `perm_mac` starts `'unsigned'`; the caller signs the new row afterwards (`covered.ts`, L03 §5.14).
 */
export function insertAgent(
  ctx: AgentsContext,
  tx: WriteTx,
  agent: NewAgent,
  principal: Principal,
  id = ctx.ids.next('agt'),
): string {
  const now = ctx.clock.now();
  const name = normalizeAgentName(agent.name);
  const row: AgentInsert = {
    id,
    name,
    name_key: agentNameKey(name),
    role: agent.role.trim(),
    description: agent.description,
    mascot_seed: agent.mascot.seed,
    mascot_shape: agent.mascot.shape,
    mascot_hue: agent.mascot.hue,
    mascot_accessory: agent.mascot.accessory,
    provider_id: agent.providerId,
    model_id: agent.modelId,
    effort: agent.effort,
    fallback_allow_crossing: 0,
    external_memory: 'off',
    external_knowledge: 0,
    external_runtime_acks: '[]',
    perm_mode: agent.permissions.mode,
    perm_send: bit(agent.permissions.send),
    perm_spend: bit(agent.permissions.spend),
    perm_delete: bit(agent.permissions.delete),
    perm_publish: bit(agent.permissions.publish),
    perm_audience: agent.permissions.audience,
    browser_profile: 'own',
    output_dir:
      ctx.covered && !ctx.covered.unlocked() ? ctx.covered.defaultDir(id) : agent.outputDir,
    origin: agent.origin,
    origin_ref: agent.originRef,
    sort_key: ctx.store.nextSortKey(),
    created_at: now,
    updated_at: now,
    ...agent.extra,
  };
  try {
    ctx.store.insert(row);
  } catch (error) {
    if (isUniqueViolation(error)) throw new KodaError('agent.name_taken');
    throw error;
  }
  ctx.covered?.inserted(tx, id);
  firstInstructions(ctx, id, agent.instructions, agent.author);
  claimLeadIfNone(ctx, tx, id, principal);
  emit(ctx, tx, 'agent.created', principal, { agentId: id });
  ctx.feed.append(tx, [agentChange(id)]);
  return id;
}
