import type { Principal } from '@koda/contracts/principal';
import type { Shortcut } from '@koda/contracts/rpc/settings';
import {
  SHORTCUT_CATALOGUE,
  normalizeKeys,
  shortcutBindingProblem,
  shortcutConflicts,
  shortcutSpec,
  type ShortcutPlatform,
  type ShortcutSpec,
} from '@koda/contracts/shortcuts';
import { KodaError } from '../kernel';
import type { CommandResult } from '../db';
import type { SettingsContext } from './context';
import { deviceOwner } from './store';
import { readValue } from './values';
import { applyWrites, planWrite } from './writes';

/**
 * `settings.shortcuts` and `settings.setShortcut` (L26 §5.4). Overrides live in the caller's
 * device setting `shortcuts.overrides`; `[]` = unassigned, no entry = the platform default.
 * Reserved keys, grammar and conflicts are judged on the Core's platform.
 */

type Overrides = Record<string, string[]>;

export function shortcutPlatform(platform: string): ShortcutPlatform {
  return platform === 'darwin' ? 'mac' : 'other';
}

/** `sendWith = 'mod-enter'` swaps the composer's `send` and `newline` defaults (§5.1). */
function defaultsFor(spec: ShortcutSpec, sendWith: string): Shortcut['defaultKeys'] {
  if (sendWith === 'mod-enter' && spec.id === 'send') {
    return { mac: ['mod', 'enter'], other: ['mod', 'enter'] };
  }
  if (sendWith === 'mod-enter' && spec.id === 'newline') {
    return { mac: ['enter'], other: ['enter'] };
  }
  return { mac: [...spec.defaultKeys.mac], other: [...spec.defaultKeys.other] };
}

function view(
  spec: ShortcutSpec,
  overrides: Overrides,
  sendWith: string,
  problem: Shortcut['problem'],
): Shortcut {
  return {
    id: spec.id,
    group: spec.group,
    labelKey: spec.labelKey,
    defaultKeys: {
      mac: [...defaultsFor(spec, sendWith).mac],
      other: [...defaultsFor(spec, sendWith).other],
    },
    context: spec.context,
    scope: spec.scope,
    keys: Object.hasOwn(overrides, spec.id) ? [...(overrides[spec.id] ?? [])] : null,
    ...(problem ? { problem } : {}),
  };
}

async function current(ctx: SettingsContext, principal: Principal) {
  const base = await ctx.base();
  const owner = deviceOwner(principal);
  return {
    base,
    overrides: readValue(ctx.store, base, 'shortcuts.overrides', owner) as Overrides,
    sendWith: readValue(ctx.store, base, 'sendWith', owner),
  };
}

/** Only the desktop app of this computer has global shortcuts. */
function problemOf(ctx: SettingsContext, principal: Principal, id: string) {
  return deviceOwner(principal) === 'local-desktop' ? ctx.globals.problem(id) : undefined;
}

export async function listShortcuts(
  ctx: SettingsContext,
  principal: Principal,
): Promise<Shortcut[]> {
  const { overrides, sendWith } = await current(ctx, principal);
  return SHORTCUT_CATALOGUE.map((spec) =>
    view(spec, overrides, sendWith, problemOf(ctx, principal, spec.id)),
  );
}

/**
 * The overrides after binding `id` to `keys` (`null` = default), or a `shortcut.*` error.
 * Shared with `settings.importLegacy`, whose shortcut entries pass the same checks.
 */
export function bindShortcut(
  overrides: Readonly<Overrides>,
  input: { id: string; keys: readonly string[] | null; replace?: boolean | undefined },
  platform: ShortcutPlatform,
  sendWith: string,
): { overrides: Overrides; conflicts: string[] } {
  const spec = shortcutSpec(input.id);
  if (!spec) throw new KodaError('shortcut.invalid', { params: { id: input.id } });
  const next: Overrides = { ...overrides };
  if (input.keys === null) {
    delete next[spec.id];
    return { overrides: next, conflicts: [] };
  }
  const keys = [...input.keys];
  const problem = shortcutBindingProblem(spec, keys, platform);
  if (problem) throw new KodaError(problem, { params: { id: spec.id } });
  // Conflicts are judged on effective keys: swapped defaults count as if they were overrides.
  const effective: Overrides = { ...next };
  for (const other of SHORTCUT_CATALOGUE) {
    const swapped = defaultsFor(other, sendWith)[platform];
    if (!Object.hasOwn(effective, other.id) && swapped !== other.defaultKeys[platform]) {
      effective[other.id] = [...swapped];
    }
  }
  const conflicts = shortcutConflicts(spec.id, keys, effective, platform);
  if (conflicts.length > 0 && input.replace !== true) {
    throw new KodaError('shortcut.conflict', {
      params: { id: spec.id, conflicts: conflicts.join(',') },
    });
  }
  for (const other of conflicts) next[other] = [];
  const defaults = defaultsFor(spec, sendWith)[platform];
  const isDefault =
    keys.length > 0 &&
    defaults.length > 0 &&
    normalizeKeys(keys, platform) === normalizeKeys(defaults, platform);
  if (isDefault) delete next[spec.id];
  else next[spec.id] = keys;
  return { overrides: next, conflicts };
}

export async function setShortcut(
  ctx: SettingsContext,
  input: { id: string; keys: string[] | null; replace?: boolean | undefined },
  principal: Principal,
): Promise<CommandResult<{ shortcut: Shortcut; conflicts: string[] }>> {
  const { base, overrides, sendWith } = await current(ctx, principal);
  const platform = shortcutPlatform(ctx.platform);
  const bound = bindShortcut(overrides, input, platform, sendWith);
  const plan = planWrite(ctx, base, 'shortcuts.overrides', bound.overrides, principal);
  const changeSeq = await applyWrites(ctx, [plan], principal);
  const spec = shortcutSpec(input.id);
  if (!spec) throw new KodaError('shortcut.invalid', { params: { id: input.id } });
  return {
    value: {
      shortcut: view(spec, bound.overrides, sendWith, problemOf(ctx, principal, spec.id)),
      conflicts: bound.conflicts,
    },
    changeSeq,
  };
}
