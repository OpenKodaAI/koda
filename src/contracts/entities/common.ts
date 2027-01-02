import * as z from 'zod';

/**
 * Enums shared by several entities. One copy each, so an agent's default and a conversation's
 * override can never disagree on the values.
 */

/** L09 §5.1 mode order: `plan` < `ask` < `auto-edit` < `full-access` (array order is that order). */
export const PERMISSION_MODES = ['plan', 'ask', 'auto-edit', 'full-access'] as const;
export const PermissionModeSchema = z.enum(PERMISSION_MODES);
export type PermissionMode = z.infer<typeof PermissionModeSchema>;

/** Rank in the L09 mode order; a higher rank is a wider mode. */
export function permissionModeRank(mode: PermissionMode): number {
  return PERMISSION_MODES.indexOf(mode);
}

/**
 * L04 §2.6 `EffortLevel`, ascending. Agents and conversations store the level as chosen; L04 maps
 * or rounds it to what the model supports (L10 §2 `effort`). `ultra` is the level of Codex above
 * `max`: the same depth of thought, and the program hands parts of the work to helpers by itself.
 * No vendor API takes it (L04 §5.6, ADR 0210).
 */
export const EFFORT_LEVELS = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
] as const;
export const EffortLevelSchema = z.enum(EFFORT_LEVELS);
export type EffortLevel = z.infer<typeof EffortLevelSchema>;
