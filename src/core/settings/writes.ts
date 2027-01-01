import { parseBridgeResult } from '@koda/contracts/host-bridge';
import type { Principal } from '@koda/contracts/principal';
import {
  SETTINGS_REGISTRY,
  SETTING_KEYS,
  settingDef,
  type SettingKey,
} from '@koda/contracts/settings';
import { KodaError } from '../kernel';
import type { ChangeEntry, CommandResult, WriteTx } from '../db';
import type { SettingsContext } from './context';
import type { SettingChange } from './ports';
import { coveredCommit, type CoveredCommit } from './covered';
import { folderProblem } from './folder-rules';
import { dropFromReview } from './review-store';
import { canonical, deviceOwner } from './store';
import { defaultOf, readValue, type EnvBase } from './values';

/**
 * Setting writes (L26 §5.1): registry validation, the state rules of §5.8, the main-side effects
 * of `launchAtLogin` and `theme`, and one short transaction that writes the rows (a value equal to
 * the default deletes the row), the change-feed entries and, after commit, `settings.changed`.
 */

export interface PlannedWrite {
  key: SettingKey;
  scope: 'workspace' | 'device';
  /** Whose device row (`local-desktop` or `device:<id>`); unused for workspace keys. */
  owner: string;
  value: unknown;
  previous: unknown;
  isDefault: boolean;
}

const FOLDER_KEYS: ReadonlySet<string> = new Set([
  'workspaceFolder',
  'git.worktreePath',
  'git.projectsFolder',
]);

function issuePaths(issues: readonly { path: readonly PropertyKey[] }[]): string {
  return issues.map((i) => i.path.map(String).join('.') || '(root)').join(', ');
}

/** The key's definition, refusing unknown and removed keys and policy `S` keys. */
export function writableDef(key: string) {
  const def = settingDef(key);
  if (!def) throw new KodaError('settings.unknown_key', { params: { key } });
  if (def.policy === 'S') throw new KodaError('settings.forbidden', { params: { key } });
  return def;
}

/** Validates one write; throws `settings.*` codes. Pure: nothing is written. */
export function planWrite(
  ctx: SettingsContext,
  base: EnvBase,
  key: string,
  raw: unknown,
  principal: Principal,
): PlannedWrite {
  const def = writableDef(key);
  const parsed = def.schema.safeParse(raw);
  if (!parsed.success) {
    throw new KodaError('settings.invalid_value', {
      params: { key },
      detail: `invalid: ${issuePaths(parsed.error.issues)}`,
    });
  }
  const k = key as SettingKey;
  const owner = deviceOwner(principal);
  const dflt = defaultOf(ctx.store, base, k, owner);
  return {
    key: k,
    scope: def.scope,
    owner,
    value: parsed.data,
    previous: readValue(ctx.store, base, k, owner),
    isDefault: canonical(parsed.data) === canonical(dflt),
  };
}

const changed = (plan: PlannedWrite) => canonical(plan.value) !== canonical(plan.previous);

const LEAD_KEY = 'workspace.leadAgentId';

/**
 * L10 §5.11: the lead is a non-archived agent, and null only while there is none (the agents
 * module clears it when the last one goes). `settings.reset` of the key is checked the same way.
 */
async function checkLead(ctx: SettingsContext, plans: readonly PlannedWrite[]) {
  const plan = plans.find((p) => p.key === LEAD_KEY && changed(p));
  if (!plan) return;
  const live = await ctx.agents.liveAgents();
  const problem =
    plan.value === null
      ? live.length > 0
        ? 'lead_required'
        : null
      : live.includes(String(plan.value))
        ? null
        : 'not_an_agent';
  if (problem) {
    throw new KodaError('settings.invalid_value', {
      params: { key: LEAD_KEY, reason: problem },
      detail: `lead: ${problem}`,
    });
  }
}

/** §5.8 folder rules, the "no active run" precondition and the L10 §5.11 lead rule. */
export async function checkState(ctx: SettingsContext, plans: readonly PlannedWrite[]) {
  await checkLead(ctx, plans);
  const folders = plans.filter((p) => FOLDER_KEYS.has(p.key) && changed(p));
  if (folders.length === 0) return;
  const outputFolders = await ctx.agents.outputFolders();
  for (const plan of folders) {
    const problem = folderProblem(String(plan.value), {
      platform: ctx.platform,
      dataDir: ctx.folders.dataDir,
      outputFolders,
    });
    if (problem) {
      throw new KodaError('settings.invalid_value', {
        params: { key: plan.key, reason: problem },
        detail: `folder: ${problem}`,
      });
    }
    if (plan.key === 'workspaceFolder' && ctx.activeRuns.count() > 0) {
      throw new KodaError('settings.precondition', {
        params: { key: plan.key, reason: 'runs_active' },
      });
    }
  }
}

/**
 * `launchAtLogin` (§5.7) is applied by main before the value is stored, so a login item that
 * cannot be set leaves the setting unchanged (§6). A headless Core has no login item to change.
 */
async function applyLoginItem(ctx: SettingsContext, plans: readonly PlannedWrite[]) {
  const plan = plans.find((p) => p.key === 'launchAtLogin' && changed(p));
  if (!plan) return;
  const openAtLogin = plan.value === true;
  const answer = await ctx.host.call('os.setLoginItem', { openAtLogin });
  const parsed = parseBridgeResult('core-to-main', 'os.setLoginItem', answer);
  if (!parsed.success) throw new KodaError('core.internal', { detail: 'os.setLoginItem answer' });
  if (!parsed.data.ok) {
    throw new KodaError('settings.precondition', {
      params: { key: 'launchAtLogin', reason: 'login_item' },
      detail: `login item method ${parsed.data.method}`,
    });
  }
}

/** `theme` of the local desktop drives `nativeTheme.themeSource` (§5.1); cosmetic, never fails. */
function applyTheme(ctx: SettingsContext, plans: readonly PlannedWrite[]) {
  const plan = plans.find((p) => p.key === 'theme' && p.owner === 'local-desktop' && changed(p));
  if (!plan) return;
  const source = plan.value as 'system' | 'light' | 'dark';
  ctx.host.call('os.setThemeSource', { source }).catch((error: unknown) => {
    ctx.logger.debug('os.setThemeSource failed', { error });
  });
}

/** `settings.changed` on the bus and to `Settings.subscribe` listeners (after commit). */
export function notifyChange(ctx: SettingsContext, change: SettingChange): void {
  ctx.emit('settings.changed', change);
  for (const listener of [...ctx.listeners]) {
    try {
      listener(change);
    } catch (error) {
      ctx.logger.error('settings listener failed', { error });
    }
  }
}

/** Writes the planned rows in one transaction; returns the change-feed head after it. */
export function commitWrites(
  ctx: SettingsContext,
  plans: readonly PlannedWrite[],
  principal: Principal,
  extra?: (tx: WriteTx) => void,
  covered: CoveredCommit = { skip: new Set(), inTx: () => undefined },
): number {
  const entries: ChangeEntry[] = plans.map((p) => ({
    topic: 'settings',
    entityId: p.key,
    op: 'upsert',
  }));
  const changeSeq = ctx.db.write((tx) => {
    for (const p of plans) {
      if (covered.skip.has(p.key)) continue;
      if (p.scope === 'workspace') {
        if (p.isDefault) ctx.store.deleteWorkspace(tx, p.key);
        else ctx.store.putWorkspace(tx, p.key, p.value, principal);
      } else if (p.isDefault) ctx.store.deleteDevice(tx, p.owner, p.key);
      else ctx.store.putDevice(tx, p.owner, p.key, p.value);
    }
    dropFromReview(
      tx,
      ctx.meta,
      plans.map((p) => p.key),
    );
    covered.inTx(tx);
    extra?.(tx);
    const seq = entries.length > 0 ? ctx.feed.append(tx, entries) : ctx.feed.head();
    tx.afterCommit(() => {
      for (const p of plans) {
        notifyChange(ctx, {
          key: p.key,
          scope: p.scope,
          principal: p.scope === 'device' ? (p.owner as Principal) : principal,
        });
      }
    });
    return seq;
  });
  applyTheme(ctx, plans);
  return changeSeq;
}

/** Checks, main-side effects, then the commit (shared by `set`, `reset` and `setShortcut`). */
export async function applyWrites(
  ctx: SettingsContext,
  plans: readonly PlannedWrite[],
  principal: Principal,
): Promise<number> {
  await checkState(ctx, plans);
  const covered = await coveredCommit(ctx.covered, plans, principal);
  await applyLoginItem(ctx, plans);
  return commitWrites(ctx, plans, principal, undefined, covered);
}

/** `settings.set` (§3). */
export async function setSetting(
  ctx: SettingsContext,
  input: { key: string; value: unknown },
  principal: Principal,
): Promise<CommandResult<{ key: string; value: unknown }>> {
  const base = await ctx.base();
  const plan = planWrite(ctx, base, input.key, input.value, principal);
  const changeSeq = await applyWrites(ctx, [plan], principal);
  return { value: { key: plan.key, value: plan.value }, changeSeq };
}

/** Settings of one owner that belong together: all of them or none. */
export async function setSettings(
  ctx: SettingsContext,
  values: Readonly<Partial<Record<SettingKey, unknown>>>,
  principal: Principal,
): Promise<number> {
  const base = await ctx.base();
  const plans = Object.entries(values).map(([key, value]) =>
    planWrite(ctx, base, key, value, principal),
  );
  return applyWrites(ctx, plans, principal);
}

/**
 * `settings.reset` (§3): each key exactly as `settings.set(key, <default>)`; atomic, so one refused
 * key refuses the call before anything changes. Absent `keys` = every device key of the caller.
 */
export async function resetSettings(
  ctx: SettingsContext,
  input: { keys?: string[] | undefined },
  principal: Principal,
): Promise<CommandResult<{ reset: SettingKey[] }>> {
  const base = await ctx.base();
  const owner = deviceOwner(principal);
  const keys = input.keys ?? SETTING_KEYS.filter((k) => SETTINGS_REGISTRY[k].scope === 'device');
  const unique = [...new Set(keys)];
  for (const key of unique) writableDef(key);
  const plans = unique.map((key) =>
    planWrite(ctx, base, key, defaultOf(ctx.store, base, key as SettingKey, owner), principal),
  );
  const changeSeq = await applyWrites(ctx, plans, principal);
  return { value: { reset: plans.map((p) => p.key) }, changeSeq };
}
