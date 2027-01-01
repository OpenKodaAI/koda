import type { EffectiveMode } from '@koda/contracts/entities/guardrails';

/**
 * Permission modes and the effective mode (L09 §5.1): `plan` < `ask` < `auto-edit` <
 * `full-access`; effective mode = min(conversation mode, every cap that applies).
 */

export const MODE_ORDER: readonly EffectiveMode[] = ['plan', 'ask', 'auto-edit', 'full-access'];

export const modeRank = (mode: EffectiveMode): number => MODE_ORDER.indexOf(mode);

export function minMode(...modes: readonly EffectiveMode[]): EffectiveMode {
  let out: EffectiveMode = 'full-access';
  for (const mode of modes) if (modeRank(mode) < modeRank(out)) out = mode;
  return out;
}

/** What §5.1's caps read about a run. Every field is the verified value its owner supplies. */
export interface ModeFacts {
  /** `conversations.permission_mode` (not MAC-covered; capped by the agent's verified mode). */
  conversationMode: EffectiveMode;
  /** The agent's `permission_mode` and whether its `perm_mac` verifies (L10, L03 §5.14). */
  agentMode: EffectiveMode;
  agentMacValid: boolean;
  unattended: boolean;
  /** The run's `initiating_principal` (`device:*` caps at `auto-edit`). */
  initiatingPrincipal: string;
  instructionSource: 'owner' | 'agent' | 'external';
  /** `min(caller's effective mode, target's mode)` for delegated runs and workers (§5.6.2). */
  delegationCap: EffectiveMode | null;
  /** `origin_mode_cap` of a routing start of an agent-created task (§5.6.3, L17). */
  originModeCap: EffectiveMode | null;
  /** The highest mode the runtime offers for the session (native: `full-access`). */
  runtimeMax: EffectiveMode;
  /** A native session on a target without an active sandbox that is not acknowledged (§5.10). */
  unacknowledgedUnsandboxed: boolean;
  /** `guardrail_state.review_pending = 1` (§5.19). */
  reviewPending: boolean;
  /** The guardrail anchor is unconfirmed (§5.19, L03 §5.14). */
  anchorUnconfirmed: boolean;
  /** The vault is `unlocked`. */
  vaultUnlocked: boolean;
}

export type ModeCap =
  | 'unattended'
  | 'device'
  | 'external'
  | 'delegation'
  | 'origin'
  | 'agent_verified'
  | 'runtime'
  | 'unsandboxed'
  | 'review_pending'
  | 'anchor_unconfirmed'
  | 'vault_locked';

/** The effective mode and the caps that lowered it (for explain and the composer's chip). */
export function effectiveMode(f: ModeFacts): { mode: EffectiveMode; caps: ModeCap[] } {
  const caps: [ModeCap, EffectiveMode][] = [];
  if (f.unattended) caps.push(['unattended', 'auto-edit']);
  if (f.initiatingPrincipal.startsWith('device:')) caps.push(['device', 'auto-edit']);
  if (f.instructionSource === 'external') caps.push(['external', 'ask']);
  if (f.delegationCap) caps.push(['delegation', f.delegationCap]);
  if (f.originModeCap) caps.push(['origin', f.originModeCap]);
  caps.push(['agent_verified', f.agentMacValid ? f.agentMode : 'ask']);
  caps.push(['runtime', f.runtimeMax]);
  if (f.unacknowledgedUnsandboxed) caps.push(['unsandboxed', 'auto-edit']);
  if (f.reviewPending) caps.push(['review_pending', 'ask']);
  if (f.anchorUnconfirmed) caps.push(['anchor_unconfirmed', 'ask']);
  if (!f.vaultUnlocked) caps.push(['vault_locked', 'ask']);
  let mode = f.conversationMode;
  const applied: ModeCap[] = [];
  for (const [cap, value] of caps) {
    if (modeRank(value) < modeRank(mode)) {
      mode = value;
      applied.push(cap);
    }
  }
  return { mode, caps: applied };
}
