import { oc } from '@orpc/contract';
import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import { LandingSchema, OnboardingStatusSchema, UserSchema } from '../entities/profile';
import {
  LegacyImportResultSchema,
  SettingEntrySchema,
  SettingKeySchema,
} from '../entities/settings';

import {
  SETTINGS_REGISTRY,
  SETTING_KEYS,
  type DeviceSettingKey,
  type SettingsRegistry,
  type WorkspaceSettingKey,
} from '../settings';
import { IdempotencyKeySchema, OkSchema, commandInput, commandResult } from './common';

/**
 * L26 §3: `settings.*`, `profile.*`, `onboarding.*`, `app.*` (M1). `profile.setAvatar` (takes an
 * L14 upload, M4) and `app.storageStats` (package P3) are not here.
 */

const NoInput = z.strictObject({});

// ---------------------------------------------------------------------------------------------
// Views

type ScopeShape<K extends keyof SettingsRegistry> = { [P in K]: SettingsRegistry[P]['schema'] };

function scopeShape(scope: 'workspace' | 'device'): Record<string, z.ZodType> {
  return Object.fromEntries(
    SETTING_KEYS.filter((k) => SETTINGS_REGISTRY[k].scope === scope).map((k) => [
      k,
      SETTINGS_REGISTRY[k].schema,
    ]),
  );
}

/** Every workspace key with its value (the default when no row exists). */
export const WorkspaceSettingsSchema = z.object(scopeShape('workspace')) as unknown as z.ZodObject<
  ScopeShape<WorkspaceSettingKey>
>;
/** Every device key with the caller's value. */
export const DeviceSettingsSchema = z.object(scopeShape('device')) as unknown as z.ZodObject<
  ScopeShape<DeviceSettingKey>
>;

export const SettingsAllSchema = z.object({
  workspace: WorkspaceSettingsSchema,
  device: DeviceSettingsSchema,
  registryVersion: z.number().int().min(1),
});
export type SettingsAll = z.infer<typeof SettingsAllSchema>;

/**
 * `settings.shortcuts` item: the catalogue entry (shortcuts.ts) merged with the caller's override.
 * `keys` is the override (`[]` = unassigned) or `null` = the default for the client's platform.
 */
export const ShortcutSchema = z.object({
  id: z.string().max(64),
  group: z.enum(['general', 'navigation', 'chat', 'code', 'global']),
  labelKey: z.string().max(200),
  defaultKeys: z.object({ mac: z.array(z.string()), other: z.array(z.string()) }),
  context: z.enum(['any', 'chat', 'code', 'composer']),
  scope: z.enum(['app', 'global']),
  keys: z.array(z.string()).nullable(),
  /** A `global` shortcut that this computer refused: another app holds the keys. */
  problem: z.enum(['taken']).optional(),
});
export type Shortcut = z.infer<typeof ShortcutSchema>;

/** L29 build manifest plus runtime versions and folders. */
export const AppAboutFullSchema = z.object({
  version: z.string().max(64),
  /** `null` when unknown (a build without L29's manifest). */
  commit: z.string().max(64).nullable(),
  buildDate: z.iso.datetime().nullable(),
  channel: z.string().max(32),
  signingTrack: z.enum(['signed', 'unsigned']),
  updateMode: z.enum(['install', 'notify', 'off']),
  electron: z.string().max(64).nullable(),
  chromium: z.string().max(64).nullable(),
  node: z.string().max(64),
  os: z.string().max(128),
  arch: z.string().max(32),
  contractVersion: z.string().max(32),
  schemaVersion: z.string().max(64).nullable(),
  dataDir: z.string().max(4096),
  logsDir: z.string().max(4096),
  crashDir: z.string().max(4096),
});
/** What a `device:` principal gets (§3). */
export const AppAboutDeviceSchema = z.strictObject({
  version: z.string().max(64),
  contractVersion: z.string().max(32),
});
export const AppAboutSchema = z.union([AppAboutFullSchema, AppAboutDeviceSchema]);

const KeyList = z.array(z.string().max(128)).max(256);

// ---------------------------------------------------------------------------------------------
// Procedures

/** §3. Errors: none. */
export const all = oc.input(NoInput).output(SettingsAllSchema);

/**
 * §3, §5.1. `value` is checked against the key's registry schema by the Core, so a bad value is
 * `settings.invalid_value` (with the Zod issue path), not `rpc.invalid_input`. Errors:
 * `settings.unknown_key`, `settings.invalid_value`, `settings.forbidden` (policy S),
 * `settings.precondition` (§5.8), `vault.locked` (widening a `guardrails.*` key), `rpc.forbidden`.
 */
export const SettingsSetInputSchema = commandInput({
  key: z.string().min(1).max(128),
  value: z.json(),
});
export const set = oc.input(SettingsSetInputSchema).output(commandResult(SettingEntrySchema));

/**
 * §3. Absent `keys` = every device key of the caller. Atomic. Errors: `settings.unknown_key`,
 * `settings.forbidden`, `vault.locked`, `rpc.forbidden` (`local_only`).
 */
export const reset = oc
  .input(commandInput({ keys: KeyList.min(1).optional() }))
  .output(commandResult(z.object({ reset: z.array(SettingKeySchema) })));

/** §3, §5.4. Errors: none. */
export const shortcuts = oc.input(NoInput).output(z.array(ShortcutSchema).max(256));

/**
 * §3, §5.4. `keys: null` = back to the default, `[]` = unassigned. Grammar is checked by the Core
 * (`shortcut.invalid`, also for an unknown id). Errors: `shortcut.reserved`, `shortcut.invalid`,
 * `shortcut.conflict` (unless `replace: true`, which unassigns the others).
 */
export const SetShortcutInputSchema = commandInput({
  id: z.string().min(1).max(64),
  keys: z.array(z.string().max(16)).max(8).nullable(),
  replace: z.boolean().optional(),
});
export const setShortcut = oc
  .input(SetShortcutInputSchema)
  .output(
    commandResult(z.object({ shortcut: ShortcutSchema, conflicts: z.array(z.string().max(64)) })),
  );

/** §3. Errors: none. */
export const profileGet = oc.input(NoInput).output(UserSchema);

/**
 * §3, §2.3. Limits are checked by the Core with `ProfileNameSchema`/`ProfileEmailSchema` so they
 * fail with the profile codes; `email: null` clears it. Errors: `profile.invalid_name`,
 * `profile.invalid_email`.
 */
export const profileUpdate = oc
  .input(
    commandInput({
      name: z.string().max(1024).optional(),
      email: z.string().max(1024).nullable().optional(),
    }),
  )
  .output(commandResult(UserSchema));

/** §3. Errors: none. */
export const profileClearAvatar = oc.input(commandInput({})).output(commandResult(UserSchema));

/** §3, §4.1. Errors: none. */
export const onboardingStatus = oc.input(NoInput).output(OnboardingStatusSchema);

/**
 * §3, §4.1, §5.9. The idempotency key is required: a repeat returns the same landing. Errors: none.
 */
export const OnboardingCompleteInputSchema = z.strictObject({
  skipped: z.boolean(),
  idempotencyKey: IdempotencyKeySchema,
});
export const onboardingComplete = oc
  .input(OnboardingCompleteInputSchema)
  .output(commandResult(z.object({ landing: LandingSchema })));

/** §3, §5.10. Devices get `AppAboutDeviceSchema` only. Errors: none. */
export const appAbout = oc.input(NoInput).output(AppAboutSchema);

/**
 * §3. Main opens the OS file manager, or for `notices` the third-party notices of the package
 * themselves. Agent outputs require local authority.
 * Errors include `agent.not_found`, `storage.invalid_dir` and `core.no_host`.
 */
export const RevealPathInputSchema = z.discriminatedUnion('which', [
  commandInput({ which: z.enum(['data', 'logs', 'crashes', 'workspace', 'notices']) }),
  commandInput({ which: z.literal('agentOutput'), agentId: idSchema('agt') }),
]);
export const appRevealPath = oc.input(RevealPathInputSchema).output(commandResult(OkSchema));

/** §3. Main shows the OS folder dialog. Errors: none. */
export const appChooseFolder = oc
  .input(commandInput({ purpose: z.enum(['workspace', 'worktrees', 'projects']) }))
  .output(
    commandResult(
      z.union([
        z.object({ path: z.string().min(1).max(4096) }),
        z.object({ cancelled: z.literal(true) }),
      ]),
    ),
  );

/**
 * §3, L30 §5.10.1. Each blob is the parsed `state` of a legacy key, validated field by field by
 * the Core. Idempotent through `kernel_meta` `settings.legacyImportedAt`. Errors: none.
 */
export const importLegacy = oc
  .input(commandInput({ preferences: z.unknown().optional(), settings: z.unknown().optional() }))
  .output(commandResult(LegacyImportResultSchema));

/** §3. The values the import left as `review`. Errors: none. */
export const legacyReview = oc.input(NoInput).output(z.array(SettingEntrySchema).max(256));

/** §3. Absent `keys` dismisses every pending item. Errors: none. */
export const dismissLegacyReview = oc
  .input(commandInput({ keys: KeyList.optional() }))
  .output(commandResult(OkSchema));

export const settingsContract = {
  settings: {
    all,
    set,
    reset,
    shortcuts,
    setShortcut,
    importLegacy,
    legacyReview,
    dismissLegacyReview,
  },
  profile: { get: profileGet, update: profileUpdate, clearAvatar: profileClearAvatar },
  onboarding: { status: onboardingStatus, complete: onboardingComplete },
  app: { about: appAbout, revealPath: appRevealPath, chooseFolder: appChooseFolder },
};

export * from './settings-meta';
