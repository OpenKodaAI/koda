import { defined, pickValue, type SettingValues } from '@/shared/preferences';
import type { SettingsValues } from './settings-store';

/** Store fields stored under a registry key of the same name (L26 §5.1). */
const SAME_NAME = [
  'launchAtLogin',
  'landingPage',
  'confirmClose',
  'keepAwake',
  'permissionMode',
  'workspaceFolder',
] as const;

/** Store fields stored under another registry key. */
const RENAMED = {
  mcpApps: 'labs.mcpApps',
  badge: 'notifications.badge',
  branchPrefix: 'git.branchPrefix',
  autoFetch: 'git.autoFetch',
  worktreePath: 'git.worktreePath',
  projectsFolder: 'git.projectsFolder',
  autoCleanupWorktrees: 'git.autoCleanupWorktrees',
  terminalScrollback: 'terminal.scrollback',
  draftPrs: 'git.draftPrs',
  coAuthor: 'git.coAuthor',
  automaticBackups: 'backup.auto',
  backupRetention: 'backup.keep',
} as const satisfies Partial<Record<keyof SettingsValues, string>>;

const DND_KEY = 'notifications.doNotDisturb';
const DND_FIELDS = ['doNotDisturb', 'dndFrom', 'dndTo'] as const;

function dnd(value: unknown): { enabled: boolean; from: string; to: string } | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { enabled, from, to } = value as Record<string, unknown>;
  return typeof enabled === 'boolean' && typeof from === 'string' && typeof to === 'string'
    ? { enabled, from, to }
    : undefined;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The store fields that differ in `values` (`settings.all`, flattened) from `current`. */
export function settingsFromCore(
  values: SettingValues,
  current: SettingsValues,
): Partial<SettingsValues> {
  const { oneOf, bool, str } = pickValue;
  const window = dnd(values[DND_KEY]);
  const read = defined<SettingsValues>({
    launchAtLogin: bool(values['launchAtLogin']),
    landingPage: oneOf(values['landingPage'], [
      'last',
      'inbox',
      'chat',
      'tasks',
      'agents',
    ] as const),
    confirmClose: bool(values['confirmClose']),
    keepAwake: bool(values['keepAwake']),
    permissionMode: oneOf(values['permissionMode'], [
      'ask',
      'auto-edit',
      'full-access',
      'plan',
    ] as const),
    workspaceFolder: str(values['workspaceFolder']),
    doNotDisturb: window?.enabled,
    dndFrom: window?.from,
    dndTo: window?.to,
    badge: bool(values[RENAMED.badge]),
    branchPrefix: str(values[RENAMED.branchPrefix]),
    autoFetch: oneOf(values[RENAMED.autoFetch], ['off', '5m', '15m', '60m'] as const),
    worktreePath: str(values[RENAMED.worktreePath]),
    projectsFolder: str(values[RENAMED.projectsFolder]),
    autoCleanupWorktrees: oneOf(values[RENAMED.autoCleanupWorktrees], [
      'off',
      '1d',
      '7d',
      '30d',
    ] as const),
    terminalScrollback: pickValue.num(values[RENAMED.terminalScrollback]),
    draftPrs: bool(values[RENAMED.draftPrs]),
    mcpApps: bool(values[RENAMED.mcpApps]),
    coAuthor: bool(values[RENAMED.coAuthor]),
    automaticBackups: bool(values[RENAMED.automaticBackups]),
    backupRetention: pickValue.num(values[RENAMED.backupRetention]),
  });
  return Object.fromEntries(
    Object.entries(read).filter(
      ([field, value]) => !same(current[field as keyof SettingsValues], value),
    ),
  ) as Partial<SettingsValues>;
}

/**
 * The `settings.set` writes `patch` implies (one per changed registry key). The three Do Not
 * Disturb fields are one value. `before = null` lists every key `patch` names (for a reset).
 */
export function settingsToCore(
  patch: Partial<SettingsValues>,
  before: SettingsValues | null,
): Record<string, unknown> {
  const changes: Record<string, unknown> = {};
  const changed = (field: keyof SettingsValues) =>
    patch[field] !== undefined && (before === null || !same(before[field], patch[field]));
  for (const field of SAME_NAME) if (changed(field)) changes[field] = patch[field];
  for (const [field, key] of Object.entries(RENAMED) as [keyof typeof RENAMED, string][]) {
    if (changed(field)) changes[key] = patch[field];
  }
  if (DND_FIELDS.some(changed)) {
    const base = before ?? (patch as SettingsValues);
    changes[DND_KEY] = {
      enabled: patch.doNotDisturb ?? base.doNotDisturb,
      from: patch.dndFrom ?? base.dndFrom,
      to: patch.dndTo ?? base.dndTo,
    };
  }
  return changes;
}
