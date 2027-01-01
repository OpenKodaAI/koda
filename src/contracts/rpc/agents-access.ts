import type * as z from 'zod';
import {
  AGENT_PERMISSION_MODES,
  AUDIENCES,
  EXTERNAL_MEMORY_LEVELS,
  TOOL_ACCESS_LEVELS,
  type AgentPatch,
  type AgentPermissions,
  type AgentToolGrantSchema,
} from '../entities/agent';
import type { ProcedureAccess } from '../procedure-meta';
import type { UpdateInput } from './agents';

/** `accessFor` of `agents.update` (L10 §3.2). Re-exported by `rpc/agents.ts`. */

// accessFor of agents.update (§3.2; L09 §3.2 widening paragraph; L04 §5.9 crossing)

type ToolGrant = z.infer<typeof AgentToolGrantSchema>;

/**
 * What the agents module's `loadForAccess(input)` supplies for `agents.update`: the stored
 * covered values and grants, and whether going from the stored model/credential to the patched
 * ones is a crossing hop by L04 §5.9 (computed by the owner with model-policy's crossing check;
 * `false` when the patch changes neither).
 */
export interface AgentAccessRow {
  permissions: AgentPermissions;
  fallbackAllowCrossing: boolean;
  tools: readonly ToolGrant[];
  modelChangeCrosses: boolean;
  /**
   * Whether the patch's `fallbackModelId` moves the fallback across a §5.9 boundary from the
   * stored one (another connection, or a billed source); `false` when the patch does not change
   * it or clears it. The stored `fallbackAllowCrossing` consent was given for the stored fallback.
   */
  fallbackChangeCrosses: boolean;
}

const rank = <T extends string>(order: readonly T[], value: T): number => order.indexOf(value);
const LETTER_RANK = { A: 1, N: 2 } as const;

function widensTools(patch: readonly ToolGrant[], stored: readonly ToolGrant[]): boolean {
  return patch.some((next) => {
    const prev = stored.find((g) => g.integrationId === next.integrationId) ?? {
      access: 'off' as const,
      requiresApproval: true,
    };
    if (rank(TOOL_ACCESS_LEVELS, next.access) > rank(TOOL_ACCESS_LEVELS, prev.access)) return true;
    return next.access !== 'off' && prev.requiresApproval && !next.requiresApproval;
  });
}

function widensRuntimeAcks(
  patch: NonNullable<AgentPatch['externalRuntimeAcks']>,
  stored: AgentPermissions['externalRuntimeAcks'],
): boolean {
  return patch.some((entry) =>
    entry.rows.some((row) => {
      const prev = stored
        .find((s) => s.runtime === entry.runtime && s.targetKey === entry.targetKey)
        ?.rows.find((r) => r.key === row.key);
      return LETTER_RANK[row.letter] > (prev ? LETTER_RANK[prev.letter] : 0);
    }),
  );
}

/** True when the patch widens access (local-only, L09 §3.2, §3.2 here). */
export function isWideningPatch(patch: AgentPatch, stored: AgentAccessRow): boolean {
  const p = patch.permissions ?? {};
  const s = stored.permissions;
  if (p.mode && rank(AGENT_PERMISSION_MODES, p.mode) > rank(AGENT_PERMISSION_MODES, s.mode))
    return true;
  if (p.canSendMessages && !s.canSendMessages) return true;
  if (p.canSpendMoney && !s.canSpendMoney) return true;
  if (p.canDeleteFiles && !s.canDeleteFiles) return true;
  if (p.canPublish && !s.canPublish) return true;
  if (p.audience && rank(AUDIENCES, p.audience) > rank(AUDIENCES, s.audience)) return true;
  if (
    p.externalMemory &&
    rank(EXTERNAL_MEMORY_LEVELS, p.externalMemory) > rank(EXTERNAL_MEMORY_LEVELS, s.externalMemory)
  )
    return true;
  if (p.externalKnowledge && !s.externalKnowledge) return true;
  if (patch.fallbackAllowCrossing && !stored.fallbackAllowCrossing) return true;
  // A consent given at the desktop for one fallback does not carry over to another provider
  // (L04 §7): re-pointing it across a boundary while it stays consented widens access.
  if (
    patch.fallbackModelId !== undefined &&
    patch.fallbackModelId !== null &&
    stored.fallbackAllowCrossing &&
    patch.fallbackAllowCrossing !== false &&
    stored.fallbackChangeCrosses
  )
    return true;
  if (patch.tools && widensTools(patch.tools, stored.tools)) return true;
  if (
    patch.externalRuntimeAcks &&
    widensRuntimeAcks(patch.externalRuntimeAcks, s.externalRuntimeAcks)
  )
    return true;
  return false;
}

/** True when the patch needs a `remote_call` approval (§3.2): folders, browser profile, limits. */
export function isSensitivePatch(patch: AgentPatch, stored: AgentAccessRow): boolean {
  const st = patch.storage ?? {};
  if (
    st.extraDirs !== undefined ||
    st.restrictToOutputDir !== undefined ||
    st.outputDir !== undefined ||
    st.limitBytes !== undefined
  )
    return true;
  if (patch.permissions?.browserProfile !== undefined) return true;
  if (patch.limits && Object.keys(patch.limits).length > 0) return true;
  const touchesModel =
    patch.providerId !== undefined ||
    patch.modelId !== undefined ||
    patch.credentialId !== undefined;
  return touchesModel && stored.modelChangeCrosses;
}

/** `accessFor` of `agents.update`. Without a stored row it fails closed (`local-only`). */
export function agentUpdateAccess(
  input: Pick<UpdateInput, 'patch'>,
  stored: AgentAccessRow | undefined,
): ProcedureAccess {
  if (!stored) return 'local-only';
  if (isWideningPatch(input.patch, stored)) return 'local-only';
  if (isSensitivePatch(input.patch, stored)) return 'remote-with-approval';
  return 'remote-allowed';
}
