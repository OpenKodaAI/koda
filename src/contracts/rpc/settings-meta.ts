import {
  USER_WAIT_TIMEOUT_MS,
  defineAccessFor,
  defineScopeFor,
  defineTopics,
  type DeviceScope,
  type ProcedureAccess,
  type ProcedureMeta,
} from '../procedure-meta';
import { settingDef } from '../settings';

/** Metadata of L26's procedures (L01 §3.2). Re-exported by `rpc/settings.ts`. */

/** Policy `L` keys are local-only; unknown and policy `S` keys reach the handler, which refuses. */
function accessForKey(key: string): ProcedureAccess {
  return settingDef(key)?.policy === 'L' ? 'local-only' : 'remote-allowed';
}

/** `settings.set`: local-only for policy-`L` keys (§3, §5.1). */
export const settingsSetAccess = defineAccessFor<{ key: string }>((input) =>
  accessForKey(input.key),
);

/** `settings.reset`: local-only when any named key is policy `L`; absent = device keys (all R). */
export const settingsResetAccess = defineAccessFor<{ keys?: string[] }>((input) =>
  (input.keys ?? []).some((key) => accessForKey(key) === 'local-only')
    ? 'local-only'
    : 'remote-allowed',
);

/**
 * Device scope by key (L26 §5.1 "scope `manage` for `W`, any device for its own `D`"): a device
 * writes its own device-scope keys with any scope (`read` is the least a paired device holds);
 * workspace keys, and unknown keys (fail closed), need `manage`.
 */
function scopeForKey(key: string): DeviceScope {
  return settingDef(key)?.scope === 'device' ? 'read' : 'manage';
}

/** `settings.set`: `manage` unless the key is a device key. */
export const settingsSetScope = defineScopeFor<{ key: string }>((input) => scopeForKey(input.key));

/** `settings.reset`: `manage` when any named key needs it; absent = the caller's device keys. */
export const settingsResetScope = defineScopeFor<{ keys?: string[] }>((input) =>
  (input.keys ?? []).some((key) => scopeForKey(key) === 'manage') ? 'manage' : 'read',
);

const SETTINGS_TOPICS = defineTopics<unknown>(() => ['settings']);
const PROFILE_TOPICS = defineTopics<unknown>(() => ['profile']);
const SMALL_INPUT = 4_096;
/** Largest registry value: 200 globs (`guardrails.denylistExtra`) of ≤ 1 KiB. */
const SETTING_INPUT = 262_144;
/**
 * `scope` for writes: L24 §5.6 puts settings rows under `manage`; L26 lets any device write its
 * own device keys. The static `scope` is therefore `read` and `scopeFor` asks for `manage` per key
 * (`settings.set`, `settings.reset`); shortcut overrides are always the caller's own device's
 * (`settings.setShortcut`, "own device"), so `read` covers them for every input. Settings writes
 * still run at disk state `critical` (L02 §5.12).
 */
export const settingsMeta = {
  'settings.all': {
    kind: 'query',
    access: 'remote-allowed',
    scope: 'read',
    since: '0.2',
    topics: SETTINGS_TOPICS,
  },
  'settings.set': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'read',
    since: '0.2',
    accessFor: settingsSetAccess,
    scopeFor: settingsSetScope,
    idempotent: true,
    allowedAtCriticalDisk: true,
    maxInputBytes: SETTING_INPUT,
  },
  'settings.reset': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'read',
    since: '0.2',
    accessFor: settingsResetAccess,
    scopeFor: settingsResetScope,
    idempotent: true,
    allowedAtCriticalDisk: true,
    maxInputBytes: 32_768,
  },
  'settings.shortcuts': {
    kind: 'query',
    access: 'remote-allowed',
    scope: 'read',
    since: '0.2',
    topics: SETTINGS_TOPICS,
  },
  'settings.setShortcut': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'read',
    since: '0.2',
    idempotent: true,
    allowedAtCriticalDisk: true,
    maxInputBytes: SMALL_INPUT,
  },
  'settings.importLegacy': {
    kind: 'command',
    access: 'local-only',
    since: '0.2',
    idempotent: true,
    maxInputBytes: SETTING_INPUT,
  },
  'settings.legacyReview': {
    kind: 'query',
    access: 'local-only',
    since: '0.2',
    topics: SETTINGS_TOPICS,
  },
  'settings.dismissLegacyReview': {
    kind: 'command',
    access: 'local-only',
    since: '0.2',
    idempotent: true,
    maxInputBytes: 32_768,
  },
  'profile.get': {
    kind: 'query',
    access: 'remote-allowed',
    scope: 'read',
    since: '0.2',
    topics: PROFILE_TOPICS,
  },
  'profile.update': {
    kind: 'command',
    access: 'local-only',
    since: '0.2',
    idempotent: true,
    maxInputBytes: SMALL_INPUT,
  },
  'profile.clearAvatar': {
    kind: 'command',
    access: 'local-only',
    since: '0.2',
    idempotent: true,
    maxInputBytes: SMALL_INPUT,
  },
  'onboarding.status': {
    kind: 'query',
    access: 'remote-allowed',
    scope: 'read',
    since: '0.2',
    topics: SETTINGS_TOPICS,
  },
  'onboarding.complete': {
    kind: 'command',
    access: 'local-only',
    since: '0.2',
    idempotent: true,
    maxInputBytes: SMALL_INPUT,
  },
  'app.about': { kind: 'query', access: 'remote-allowed', scope: 'read', since: '0.2' },
  'app.revealPath': {
    kind: 'command',
    access: 'local-only',
    since: '0.2',
    maxInputBytes: SMALL_INPUT,
  },
  'app.chooseFolder': {
    kind: 'command',
    access: 'local-only',
    since: '0.2',
    maxInputBytes: SMALL_INPUT,
    timeoutMs: USER_WAIT_TIMEOUT_MS,
  },
} as const satisfies Record<string, ProcedureMeta>;
