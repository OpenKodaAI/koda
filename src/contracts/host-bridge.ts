import * as z from 'zod';
import {
  COMPUTER_MESSAGES,
  COMPUTER_TO_CORE_CALLS,
  COMPUTER_TO_MAIN_CALLS,
} from './computer-bridge';
import { PERMISSIONS_MESSAGES, PERMISSIONS_TO_MAIN_CALLS } from './permissions-bridge';
import { PathGrantSchema } from './schemas/path-grant';
import { AbsolutePathSchema } from './entities/vault';
import { READ_BYTES } from './entities/uploads';
import { BlobIdSchema } from './entities/storage';
import { PresenceSchema } from './entities/inbox';
import { CrashSenderSchema, UpdateRecoverySchema, UpdateStateSchema } from './entities/release';
import { InAppRouteSchema } from './entities/search';
import { MicrophoneActionSchema, MicrophoneAnswerSchema } from './entities/voice';
import { KodaErrorSchema } from './schemas/error';

/**
 * Main ⇄ Core control channel (L01 §3.6), carried over the utilityProcess `parentPort`. Validated
 * with Zod at both ends; never reachable from any client. Two message shapes:
 *
 * - **notifications** (`type: <name>`): one way, no answer (`attachClient`, `ready`, `activity`…);
 * - **calls** (`type: 'call'`, `id`, `method`, `params`) answered by one **reply**
 *   (`type: 'reply'`, same `id`, `ok` + `result` or `error`). Ids are positive integers, unique per
 *   direction while a call is open; each side keeps its own counter. A call with no reply within
 *   its timeout (default `BRIDGE_TIMEOUT_MS`; `null` = none, for OS dialogs) fails in the caller
 *   with `core.host_timeout` (retryable); main answering with an error fails it with main's code;
 *   in headless mode every Core → main call fails with `core.no_host`.
 *
 * The caller validates a reply's `result` with `parseBridgeResult(direction, method, result)`.
 * Every message of L01 §3.6 has a schema here.
 */

/** L01 §3.6 default call timeout. */
export const BRIDGE_TIMEOUT_MS = 10_000;
/** A feed and its signature come from the internet. Shorter than the deadline of `updates.check`. */
export const UPDATE_CHECK_TIMEOUT_MS = 45_000;
/** Main pings every 5 s; 3 consecutive missed pongs (15 s) kill the Core (L01 §4.1). */
export const PING_INTERVAL_MS = 5_000;
export const MISSED_PONGS_LIMIT = 3;
/** How long a Core may say nothing before `ready` (L01 §4.1). */
export const START_TIMEOUT_MS = 30_000;
/**
 * The same while a step of `boot.progress` runs (R5668). The copy of a large database, or one
 * migration of it, holds the thread of the Core, so it cannot say that it is still at work.
 */
export const STEP_TIMEOUT_MS = 30 * 60_000;
/** `activity` is pushed on every change, debounced (L01 §3.6). */
export const ACTIVITY_DEBOUNCE_MS = 250;

const ClientId = z.string().min(1).max(64);
const CallId = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const AbsolutePath = z
  .string()
  .min(1)
  .max(4_096)
  .refine((p) => !p.includes('\0'), 'path contains NUL');
const MessageKey = z.string().min(1).max(200);
const Params = z.record(z.string().max(64), z.union([z.string().max(4_096), z.number()]));
/** Standard base64 of a binary value (keys, wrapped keys). */
const Base64 = z
  .string()
  .max(16_384)
  .regex(/^[A-Za-z0-9+/]*={0,2}$/);
/** The id the Core gave a notification; it names nothing outside the Core. */
const NotificationId = z.string().min(1).max(64);
const LegacyValue = z.string().max(1_048_576);

/** Core lifecycle states (L01 §4.2); also `system.health.state`. */
export const CoreStateSchema = z.enum(['booting', 'ready', 'suspended', 'draining', 'closing']);
export type CoreState = z.infer<typeof CoreStateSchema>;

/** L01 §5.5 `Activity`; also the output of `system.activity`. */
export const ActivitySchema = z.object({
  /** Runs that work here: a quit ends them. */
  runningRuns: z.number().int().min(0),
  /** Runs waiting on approval or input. */
  waitingRuns: z.number().int().min(0),
  queuedRuns: z.number().int().min(0),
  heldRuns: z.number().int().min(0),
  activeTerminals: z.number().int().min(0),
  activeComputerUse: z.boolean(),
  keepAwake: z.boolean(),
  /** The remote server is `listening` (L01 §5.5, L24 §4.1). Absent: it is not. */
  remoteListening: z.boolean().optional(),
  /** Runs that work on hosts with a link now (L24b). They go on without this computer. Absent: none. */
  hostRuns: z.number().int().min(1).optional(),
  /** An automation or a routine is on (L18). Absent: none is. */
  automationsEnabled: z.boolean().optional(),
});
export type Activity = z.infer<typeof ActivitySchema>;

/** `active` of L01 §5.5: what the quit gate and the tray read. */
export function isActive(activity: Activity): boolean {
  return activity.runningRuns + activity.activeTerminals > 0 || activity.activeComputerUse;
}

export const ShutdownReasonSchema = z.enum(['quit', 'update', 'restart', 'os-shutdown']);
export const BootPhaseSchema = z.enum(['backup', 'migrate', 'recovery']);
export const ExternalUrlSourceSchema = z.enum(['server', 'link']);
export const ThemeSourceSchema = z.enum(['system', 'light', 'dark']);

// ---------------------------------------------------------------------------------------------
// Calls: params and result per method.

interface CallSpec {
  params: z.ZodType;
  result: z.ZodType;
  /** Milliseconds; `null` = no timeout (a dialog waits for the person). */
  timeoutMs: number | null;
}

const NoParams = z.strictObject({});
const Ok = z.object({ ok: z.literal(true) });
const LoginItemResult = z.object({ ok: z.boolean(), method: z.string().max(64) });

const NumericDropIdentity = z.strictObject({
  dev: z.number().int(),
  ino: z.number().int().nonnegative(),
  size: z.int().nonnegative(),
  mtimeMs: z.number(),
});
const ExactDropIdentity = z.strictObject({
  dev: z
    .string()
    .max(21)
    .regex(/^-?(0|[1-9][0-9]*)$/),
  ino: z
    .string()
    .max(20)
    .regex(/^[1-9][0-9]*$/),
  size: z.int().nonnegative(),
  mtimeNs: z
    .string()
    .max(24)
    .regex(/^-?(0|[1-9][0-9]*)$/),
});
const DropIdentitySchema = z.union([NumericDropIdentity, ExactDropIdentity]);
export function exactDropIdentity(stat: {
  dev: bigint;
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
}) {
  return {
    dev: String(stat.dev),
    ino: String(stat.ino),
    size: Number(stat.size),
    mtimeNs: String(stat.mtimeNs),
  };
}
export type DropIdentity = z.infer<typeof DropIdentitySchema>;

const FrameToken = z.string().regex(/^[0-9a-f]{32}$/);
const Mime = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i);
const FrameData = z.base64().max(14 * 1024 * 1024);

/** main → Core calls. */
export const MAIN_TO_CORE_CALLS = {
  'paths.grant': {
    params: z
      .strictObject({
        clientId: ClientId,
        paths: z.array(AbsolutePathSchema).min(1).max(200),
        identities: z.array(DropIdentitySchema).min(1).max(200).optional(),
      })
      .refine(({ paths, identities }) => !identities || identities.length === paths.length),
    result: z.strictObject({ tokens: z.array(PathGrantSchema).max(200) }),
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  'blobs.resolve': {
    params: z.strictObject({
      id: BlobIdSchema,
      derivative: z.enum(['display-image', 'thumbnail']).optional(),
    }),
    result: z
      .strictObject({ path: AbsolutePathSchema, mime: Mime, size: z.int().nonnegative() })
      .nullable(),
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  'frames.resolve': {
    params: z.strictObject({
      id: FrameToken,
      clientId: ClientId.optional(),
      action: z.enum(['mount', 'touch', 'unmount']).optional(),
    }),
    result: z
      .strictObject({
        data: FrameData,
        kind: z.enum(['artifact', 'mcp-app']).optional(),
        connectDomains: z.array(z.string().min(1).max(2048)).max(64),
      })
      .nullable(),
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  'artifacts.resolveFrame': {
    params: z.strictObject({
      token: FrameToken,
      clientId: ClientId.optional(),
      entry: z.boolean().optional(),
      path: z.string().min(1).max(4096),
      offset: z.int().nonnegative().optional(),
    }),
    result: z
      .strictObject({
        mime: Mime,
        data: z.base64().max(Math.ceil(READ_BYTES / 3) * 4),
        size: z.int().nonnegative(),
      })
      .nullable(),
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  'activity.read': { params: NoParams, result: ActivitySchema, timeoutMs: 2_000 },
  /** M9 (L23 §5.7). */
  ...COMPUTER_TO_CORE_CALLS,
  /** Liveness, every `PING_INTERVAL_MS`; the reply is the `pong`. */
  ping: {
    params: NoParams,
    result: z.object({ state: CoreStateSchema, eventLoopLagMs: z.number().min(0) }),
    timeoutMs: PING_INTERVAL_MS,
  },
  /**
   * `koda-img://proxy/<base64url(url)>[?t=<token>]` (L03 §5.8): main asks the Core for a remote
   * image; the Core serves it only for an allow-listed URL or a valid `media.allowOnce` token,
   * through `net.guardedFetch` consumer `image-proxy`. `blocked` names the host the renderer's
   * placeholder shows (a hop off the list, or no token).
   */
  'media.fetchImage': {
    params: z.strictObject({
      url: z.string().min(1).max(2_048),
      token: z.string().min(1).max(128).optional(),
    }),
    result: z.discriminatedUnion('status', [
      z.object({
        status: z.literal('ok'),
        contentType: z.string().min(1).max(64),
        // 10 MiB decoded at most (the `image-proxy` cap), base64.
        data: z.string().max(14 * 1024 * 1024),
      }),
      z.object({ status: z.literal('blocked'), host: z.string().max(253) }),
      z.object({ status: z.literal('failed'), code: z.string().min(1).max(64) }),
    ]),
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
} as const satisfies Record<string, CallSpec>;

/** Core → main calls. */
export const CORE_TO_MAIN_CALLS = {
  /** `safeStorage` backend (Linux `getSelectedStorageBackend()`; `keychain`/`dpapi` elsewhere). */
  'vault.backend': {
    params: NoParams,
    result: z.object({ backend: z.string().min(1).max(64), asyncAvailable: z.boolean() }),
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  /** `safeStorage.encryptStringAsync` of the base64 data key (L03 §5.1). Main keeps no copy. */
  'vault.wrap': {
    params: z.strictObject({ key: Base64 }),
    result: z.object({ wrapped: Base64 }),
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  /** `safeStorage.decryptStringAsync`; one unwrap per boot. */
  'vault.unwrap': {
    params: z.strictObject({ wrapped: Base64 }),
    result: z.object({ key: Base64 }),
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  /** UI-phase `koda.preferences` / `koda.settings` from the old origins' leveldb (L30 §5.10.1). */
  'legacy.readUiSettings': {
    params: NoParams,
    result: z
      .object({
        preferences: LegacyValue.optional(),
        settings: LegacyValue.optional(),
        origin: z.string().min(1).max(512),
      })
      .nullable(),
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  /** Folder dialog; `path: null` when cancelled. The Core mints the path grant (L03 §5.8). */
  'os.pickFolder': {
    params: z.strictObject({
      titleKey: MessageKey.optional(),
      defaultPath: AbsolutePath.optional(),
    }),
    result: z.object({ path: AbsolutePath.nullable() }),
    timeoutMs: null,
  },
  /** File dialog; `paths: []` when cancelled. */
  'os.pickFiles': {
    params: z.strictObject({
      titleKey: MessageKey.optional(),
      multiple: z.boolean().optional(),
      extensions: z
        .array(z.string().regex(/^[A-Za-z0-9]{1,16}$/))
        .max(32)
        .optional(),
    }),
    result: z.object({ paths: z.array(AbsolutePath).max(1_000) }),
    timeoutMs: null,
  },
  /** Save dialog; `path: null` when cancelled. The parent directory must exist (L03 §5.8). */
  'os.pickSave': {
    params: z.strictObject({
      titleKey: MessageKey.optional(),
      defaultName: z.string().min(1).max(255).optional(),
      extensions: z
        .array(z.string().regex(/^[A-Za-z0-9]{1,16}$/))
        .max(32)
        .optional(),
    }),
    result: z.object({ path: AbsolutePath.nullable() }),
    timeoutMs: null,
  },
  /**
   * Main opens the URL only when `isOpenableExternalUrl(url, source)` passes (L03 §5.12), else it
   * replies with `net.blocked_scheme` and opens nothing. The Core checks the same function first.
   */
  'os.openExternal': {
    params: z.strictObject({ url: z.string().min(1).max(8_192), source: ExternalUrlSourceSchema }),
    result: Ok,
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  /**
   * What only Electron knows about the user's OS session: `app.getPreferredSystemLanguages()` and
   * the reduced-motion preference. Feeds the first-run defaults of `locale` and `reducedMotion`
   * (L26 §2.1); the headless Core has no host and falls back to `en` / `false`.
   */
  'os.environment': {
    params: NoParams,
    result: z.object({
      systemLanguages: z.array(z.string().min(1).max(64)).max(32),
      reducedMotion: z.boolean(),
    }),
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  /** Reveal a file or folder in the OS file manager (L26 `app.revealPath`). */
  'os.showItemInFolder': {
    params: z.strictObject({ path: AbsolutePath }),
    result: Ok,
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  'os.openPath': {
    params: z.strictObject({ path: AbsolutePathSchema }),
    result: Ok,
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  'os.trashItem': {
    params: z.strictObject({ path: AbsolutePathSchema }),
    result: Ok,
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  /** Native confirmation (L03 §3 "native confirm"); a renderer cannot answer it. */
  'os.confirm': {
    params: z.strictObject({
      titleKey: MessageKey,
      detailKey: MessageKey,
      params: Params.optional(),
    }),
    result: z.object({ confirmed: z.boolean() }),
    timeoutMs: null,
  },
  /** `secrets.copy` (L03 §5.3): main writes the clipboard and clears it after `clearAfterMs`. */
  'os.clipboardWriteSecret': {
    params: z.strictObject({
      value: z.string().min(1).max(65_536),
      clearAfterMs: z.number().int().min(1_000).max(600_000),
    }),
    result: Ok,
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  /**
   * The text of the clipboard, only if all of it has `shape` (L16 §5.1.1). Anything else the person
   * copied never leaves main.
   */
  'os.clipboardMatch': {
    params: z.strictObject({ shape: z.string().min(1).max(200) }),
    result: z.object({ text: z.string().max(8_192).nullable() }),
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  /** `launchAtLogin` (L26 §5.7); `method` per release track (L29). */
  'os.setLoginItem': {
    params: z.strictObject({ openAtLogin: z.boolean() }),
    result: LoginItemResult,
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  /**
   * The login item as the OS reports it (L26 §5.7: re-read at boot, a removal in the OS sets
   * `launchAtLogin` to false). `null` = this platform or track cannot tell.
   */
  'os.getLoginItem': {
    params: NoParams,
    result: z.object({ openAtLogin: z.boolean().nullable() }),
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  /** `nativeTheme.themeSource` from the `theme` setting (L26). */
  'os.setThemeSource': {
    params: z.strictObject({ source: ThemeSourceSchema }),
    result: Ok,
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  /**
   * M3 (L01 §3.6, L03 §5.14): the guardrail anchor in the macOS Keychain item
   * `dev.koda.guardrail-anchor.<instance.id>`, written only by main. Other platforms answer
   * `{ unsupported: true }` and the Core keeps the anchor in `kernel_meta`. Never awaited inside
   * a `db.write` transaction. The anchor is a sealed state hash, never a secret.
   */
  /**
   * `instanceId` (kernel_meta `instance.id`) names the Keychain item
   * `dev.koda.guardrail-anchor.<instanceId>`, so a data dir never reads another instance's anchor.
   */
  'vault.anchorRead': {
    params: z.strictObject({ instanceId: z.string().min(1).max(64) }),
    result: z.union([
      z.object({ anchor: z.string().max(4_096).nullable() }),
      z.object({ unsupported: z.literal(true) }),
    ]),
    timeoutMs: 2_000,
  },
  'vault.anchorWrite': {
    params: z.strictObject({
      instanceId: z.string().min(1).max(64),
      anchor: z.string().min(1).max(4_096),
    }),
    result: z.union([Ok, z.object({ unsupported: z.literal(true) })]),
    timeoutMs: 2_000,
  },
  'vault.anchorDelete': {
    params: z.strictObject({ instanceId: z.string().min(1).max(64) }),
    result: z.union([Ok, z.object({ unsupported: z.literal(true) })]),
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  /** M3 (L01 §3.6, L22): Electron `app.getAppMetrics()` plus main's online state. */
  'os.appMetrics': {
    params: NoParams,
    result: z.object({
      processes: z
        .array(
          z.object({
            pid: z.number().int().min(0),
            type: z.string().min(1).max(64),
            memoryBytes: z.number().int().min(0).nullable(),
            /** Share of the whole machine: 100 is every core busy (R4427). */
            cpuPercent: z.number().min(0).nullable(),
          }),
        )
        .max(256),
      online: z.boolean(),
    }),
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  /**
   * The microphone of this computer (L14 §5.5). The question of the system waits for the person, so
   * the call has no timeout.
   */
  'os.microphone': {
    params: z.strictObject({ action: z.enum(['read', ...MicrophoneActionSchema.options]) }),
    result: MicrophoneAnswerSchema,
    timeoutMs: null,
  },
  /** M3 (L01 §3.6, L26): global shortcuts of the catalogue (`kill-switch`, …). */
  'os.globalShortcut.register': {
    params: z.strictObject({
      accelerator: z.string().min(1).max(128),
      id: z.string().min(1).max(64),
    }),
    result: z.object({ ok: z.boolean() }),
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  'os.globalShortcut.unregister': {
    params: z.strictObject({
      accelerator: z.string().min(1).max(128),
      id: z.string().min(1).max(64),
    }),
    result: Ok,
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  /** M3 (L01 §3.6, L09): tray menu state, including the kill switch item. */
  'tray.setState': {
    params: z.strictObject({ activity: ActivitySchema, killSwitchEngaged: z.boolean() }),
    result: Ok,
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  /** Removes the login item by every method L29 may have used (L02 §5.11 wipe, L29 §5.11). */
  'loginItem.remove': {
    params: NoParams,
    result: LoginItemResult,
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  /** Removes every OS wake entry under Koda's name (L02 §5.11 wipe, L29 §5.11). */
  'power.cancelAllWakes': {
    params: NoParams,
    result: z.object({ ok: z.boolean(), removed: z.number().int().min(0) }),
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  /** M7 (L25 §5.10): how long the computer has gone without input. */
  'os.idleTime': {
    params: NoParams,
    result: z.object({ seconds: z.number().min(0) }),
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  /** M7 (L25 §5.12): what waits for the user. 0 removes the badge. */
  'os.setBadge': {
    params: z.strictObject({ count: z.int().min(0) }),
    result: Ok,
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  /**
   * M7 (L25 §5.9): one OS notification. Main translates the keys; `bodyText` is text the user is
   * allowed to see there and is never logged. The same id replaces the notification.
   */
  'notify.show': {
    params: z.strictObject({
      id: NotificationId,
      titleKey: MessageKey,
      titleParams: Params.optional(),
      bodyKey: MessageKey.optional(),
      bodyParams: Params.optional(),
      bodyText: z.string().max(140).optional(),
      href: InAppRouteSchema,
      silent: z.boolean(),
    }),
    result: Ok,
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  'notify.withdraw': {
    params: z.strictObject({ id: NotificationId }),
    result: Ok,
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  /**
   * M7 (L01 §5.6, L18 §5.4): the only wake timer Koda keeps; a new one replaces it. macOS may ask
   * for an administrator, so the call has no deadline.
   */
  'power.scheduleWake': {
    params: z.strictObject({ at: z.iso.datetime() }),
    result: z.object({
      ok: z.boolean(),
      method: z.string().max(64),
      reason: z.enum(['permission', 'unsupported']).optional(),
    }),
    timeoutMs: null,
  },
  'power.cancelWake': {
    params: NoParams,
    result: z.object({ ok: z.boolean() }),
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  /** M9 (L23 §5.3, §5.4, §5.7). */
  ...COMPUTER_TO_MAIN_CALLS,
  ...PERMISSIONS_TO_MAIN_CALLS,
  /** M11 (L29 §3): main owns the updater. An answer can be an error of `update.*`. */
  'update.check': {
    params: z.strictObject({ installAnyway: z.boolean() }),
    result: UpdateStateSchema,
    timeoutMs: UPDATE_CHECK_TIMEOUT_MS,
  },
  'update.download': {
    params: NoParams,
    result: UpdateStateSchema,
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  'update.install': {
    params: z.strictObject({ force: z.boolean() }),
    result: Ok,
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  'update.openDownloadPage': { params: NoParams, result: Ok, timeoutMs: BRIDGE_TIMEOUT_MS },
  'update.recovery': {
    params: NoParams,
    result: z.strictObject({ recovery: UpdateRecoverySchema.nullable() }),
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
  /** Asks the person, so it has no deadline. Main stops the Core after its answer. */
  'update.goBack': {
    params: z.strictObject({ version: UpdateRecoverySchema.shape.previousVersion }),
    result: Ok,
    timeoutMs: null,
  },
  /** M11 (L29 §5.9.2): the reports in `crash/outbox/` and the last answer of their server. */
  'crash.uploadStatus': {
    params: NoParams,
    result: CrashSenderSchema,
    timeoutMs: BRIDGE_TIMEOUT_MS,
  },
} as const satisfies Record<string, CallSpec>;

export type MainToCoreMethod = keyof typeof MAIN_TO_CORE_CALLS;
export type ServiceCall = Exclude<MainToCoreMethod, 'ping' | 'activity.read'>;
export type CoreToMainMethod = keyof typeof CORE_TO_MAIN_CALLS;
export type BridgeParams<M extends CoreToMainMethod> = z.infer<
  (typeof CORE_TO_MAIN_CALLS)[M]['params']
>;
export type BridgeResult<M extends CoreToMainMethod> = z.infer<
  (typeof CORE_TO_MAIN_CALLS)[M]['result']
>;
export type MainCallParams<M extends MainToCoreMethod> = z.infer<
  (typeof MAIN_TO_CORE_CALLS)[M]['params']
>;
export type MainCallResult<M extends MainToCoreMethod> = z.infer<
  (typeof MAIN_TO_CORE_CALLS)[M]['result']
>;

function callSchema<M extends string, P extends z.ZodType>(method: M, params: P) {
  return z.object({ type: z.literal('call'), id: CallId, method: z.literal(method), params });
}

const MainToCoreCallSchema = z.discriminatedUnion('method', [
  callSchema('paths.grant', MAIN_TO_CORE_CALLS['paths.grant'].params),
  callSchema('blobs.resolve', MAIN_TO_CORE_CALLS['blobs.resolve'].params),
  callSchema('frames.resolve', MAIN_TO_CORE_CALLS['frames.resolve'].params),
  callSchema('artifacts.resolveFrame', MAIN_TO_CORE_CALLS['artifacts.resolveFrame'].params),
  callSchema('ping', MAIN_TO_CORE_CALLS.ping.params),
  callSchema('activity.read', MAIN_TO_CORE_CALLS['activity.read'].params),
  callSchema('computer.stopped', MAIN_TO_CORE_CALLS['computer.stopped'].params),
  callSchema('media.fetchImage', MAIN_TO_CORE_CALLS['media.fetchImage'].params),
]);

const C = CORE_TO_MAIN_CALLS;
const CoreToMainCallSchema = z.discriminatedUnion('method', [
  callSchema('vault.backend', C['vault.backend'].params),
  callSchema('vault.wrap', C['vault.wrap'].params),
  callSchema('vault.unwrap', C['vault.unwrap'].params),
  callSchema('legacy.readUiSettings', C['legacy.readUiSettings'].params),
  callSchema('os.pickFolder', C['os.pickFolder'].params),
  callSchema('os.pickFiles', C['os.pickFiles'].params),
  callSchema('os.pickSave', C['os.pickSave'].params),
  callSchema('os.openExternal', C['os.openExternal'].params),
  callSchema('os.environment', C['os.environment'].params),
  callSchema('os.openPath', C['os.openPath'].params),
  callSchema('os.trashItem', C['os.trashItem'].params),
  callSchema('os.showItemInFolder', C['os.showItemInFolder'].params),
  callSchema('os.confirm', C['os.confirm'].params),
  callSchema('os.clipboardWriteSecret', C['os.clipboardWriteSecret'].params),
  callSchema('os.clipboardMatch', C['os.clipboardMatch'].params),
  callSchema('os.setLoginItem', C['os.setLoginItem'].params),
  callSchema('os.getLoginItem', C['os.getLoginItem'].params),
  callSchema('os.setThemeSource', C['os.setThemeSource'].params),
  callSchema('loginItem.remove', C['loginItem.remove'].params),
  callSchema('power.cancelAllWakes', C['power.cancelAllWakes'].params),
  callSchema('vault.anchorRead', C['vault.anchorRead'].params),
  callSchema('vault.anchorWrite', C['vault.anchorWrite'].params),
  callSchema('vault.anchorDelete', C['vault.anchorDelete'].params),
  callSchema('os.appMetrics', C['os.appMetrics'].params),
  callSchema('os.microphone', C['os.microphone'].params),
  callSchema('os.globalShortcut.register', C['os.globalShortcut.register'].params),
  callSchema('os.globalShortcut.unregister', C['os.globalShortcut.unregister'].params),
  callSchema('tray.setState', C['tray.setState'].params),
  callSchema('os.idleTime', C['os.idleTime'].params),
  callSchema('os.setBadge', C['os.setBadge'].params),
  callSchema('notify.show', C['notify.show'].params),
  callSchema('notify.withdraw', C['notify.withdraw'].params),
  callSchema('power.scheduleWake', C['power.scheduleWake'].params),
  callSchema('power.cancelWake', C['power.cancelWake'].params),
  callSchema('computer.displays', C['computer.displays'].params),
  callSchema('computer.capture', C['computer.capture'].params),
  callSchema('computer.startDriver', C['computer.startDriver'].params),
  callSchema('computer.indicator.show', C['computer.indicator.show'].params),
  callSchema('computer.indicator.update', C['computer.indicator.update'].params),
  callSchema('computer.indicator.hide', C['computer.indicator.hide'].params),
  callSchema('computer.browserProcess', C['computer.browserProcess'].params),
  callSchema('computer.approvalPanel.show', C['computer.approvalPanel.show'].params),
  callSchema('computer.approvalPanel.update', C['computer.approvalPanel.update'].params),
  callSchema('computer.approvalPanel.hide', C['computer.approvalPanel.hide'].params),
  callSchema('computer.selfTest', C['computer.selfTest'].params),
  callSchema('computer.wasInjected', C['computer.wasInjected'].params),
  callSchema('computer.permissions', C['computer.permissions'].params),
  callSchema('computer.requestPermission', C['computer.requestPermission'].params),
  callSchema('os.permissions.read', C['os.permissions.read'].params),
  callSchema('os.permissions.request', C['os.permissions.request'].params),
  callSchema('update.check', C['update.check'].params),
  callSchema('update.download', C['update.download'].params),
  callSchema('update.install', C['update.install'].params),
  callSchema('update.openDownloadPage', C['update.openDownloadPage'].params),
  callSchema('update.recovery', C['update.recovery'].params),
  callSchema('update.goBack', C['update.goBack'].params),
  callSchema('crash.uploadStatus', C['crash.uploadStatus'].params),
]);

/** The answer to a call of the other direction; `result` is checked with `parseBridgeResult`. */
export const BridgeReplySchema = z.discriminatedUnion('ok', [
  z.object({ type: z.literal('reply'), id: CallId, ok: z.literal(true), result: z.unknown() }),
  z.object({ type: z.literal('reply'), id: CallId, ok: z.literal(false), error: KodaErrorSchema }),
]);

// ---------------------------------------------------------------------------------------------
// Messages.

export const MainToCoreMessageSchema = z.discriminatedUnion('type', [
  /**
   * A client port is transferred with this message (L01 §3.1). `local-desktop` for a window;
   * `system` for main's bridge-internal client, which may call only `feed.changes` and
   * `settings.all` (L01 §3.6, §5.9) and has no window (`windowId: null`). A `local-desktop`
   * without a window is `--prepare-removal`: nobody is there to answer a dialog (L29 §5.11).
   */
  z
    .object({
      type: z.literal('attachClient'),
      clientId: ClientId,
      windowId: z.number().int().nullable(),
      principal: z.enum(['local-desktop', 'system']),
    })
    .refine((m) => m.principal !== 'system' || m.windowId === null, {
      message: 'the system client has no window',
    }),
  z.object({ type: z.literal('detachClient'), clientId: ClientId }),
  z.strictObject({ type: z.literal('ptyHost.port'), ptyEpoch: z.int().positive() }),
  /** M9 (L23 §5.3, §5.4). */
  ...COMPUTER_MESSAGES,
  /** L26 §5.14. */
  ...PERMISSIONS_MESSAGES,
  z.object({
    type: z.literal('prepareShutdown'),
    reason: ShutdownReasonSchema,
    deadlineMs: z.number().int().min(0).max(60_000),
  }),
  /** OS sleep and wake (L01 §5.6). */
  z.object({ type: z.literal('suspend') }),
  z.object({ type: z.literal('resume') }),
  z.object({ type: z.literal('screen.locked') }),
  z.object({ type: z.literal('screen.unlocked') }),
  /** Main's `net.isOnline()` changed. */
  z.object({ type: z.literal('network.changed'), online: z.boolean() }),
  /** M3 (L01 §3.6): user input on OS surfaces. */
  z.object({ type: z.literal('shortcut.fired'), id: z.string().min(1).max(64) }),
  z.object({
    type: z.literal('tray.action'),
    /** Main opens the window and quits by itself. */
    action: z.literal('engage-kill-switch'),
  }),
  /** M7 (L25 §5.10): what a window shows. `PresenceSchema` is also `notifications.setPresence`. */
  PresenceSchema.extend({ type: z.literal('presence') }),
  /** M7 (L25): the user clicked the notification `notify.show` drew. */
  z.object({ type: z.literal('notify.clicked'), id: NotificationId }),
  /** M11 (L29 §4.1): after each change of the updater, and once when the Core is ready. */
  z.object({ type: z.literal('update.state'), update: UpdateStateSchema }),
  MainToCoreCallSchema,
  BridgeReplySchema,
]);

export const CoreToMainMessageSchema = z.discriminatedUnion('type', [
  /** A long step of the boot begins (`step < of`), or the last one is over (`step = of`; L01 §5.2). */
  z.object({
    type: z.literal('boot.progress'),
    phase: BootPhaseSchema,
    step: z.number().int().min(0),
    of: z.number().int().min(0),
  }),
  z.object({
    type: z.literal('ready'),
    coreEpoch: z.number().int().min(0),
    bootMs: z.number().min(0),
    safeMode: z.boolean(),
  }),
  z.object({ type: z.literal('fatal'), error: KodaErrorSchema }),
  /** On every change, debounced `ACTIVITY_DEBOUNCE_MS` (tray, power blocker, quit gate). */
  z.object({ type: z.literal('activity'), activity: ActivitySchema }),
  CoreToMainCallSchema,
  BridgeReplySchema,
]);

export type MainToCoreMessage = z.infer<typeof MainToCoreMessageSchema>;
export type CoreToMainMessage = z.infer<typeof CoreToMainMessageSchema>;

/**
 * Compatibility names. `MainToCoreSchema` is the full main → Core union. `CoreToMainSchema` is the
 * M0 subset (`ready`, `fatal`) because the M0 supervisor treats every non-`fatal` message as
 * `ready`; it goes away when P1 moves `src/main` to `CoreToMainMessageSchema`.
 */
export const MainToCoreSchema = MainToCoreMessageSchema;
export type MainToCore = MainToCoreMessage;
/** M0 subset; new code uses `CoreToMainMessageSchema`. */
export const CoreToMainSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('ready'),
    coreEpoch: z.number().int().min(0),
    bootMs: z.number().min(0),
    safeMode: z.boolean(),
  }),
  z.object({ type: z.literal('fatal'), error: KodaErrorSchema }),
]);
/** M0 subset; new code uses `CoreToMainMessage`. */
export type CoreToMain = z.infer<typeof CoreToMainSchema>;
export type BridgeReply = z.infer<typeof BridgeReplySchema>;
export type MainToCoreCall = z.infer<typeof MainToCoreCallSchema>;
export type CoreToMainCall = z.infer<typeof CoreToMainCallSchema>;

/** Timeout of a call, `null` for none. */
export function bridgeTimeoutMs(
  direction: 'core-to-main' | 'main-to-core',
  method: string,
): number | null {
  const table: Record<string, CallSpec> =
    direction === 'core-to-main' ? CORE_TO_MAIN_CALLS : MAIN_TO_CORE_CALLS;
  return Object.hasOwn(table, method) ? (table[method]?.timeoutMs ?? null) : BRIDGE_TIMEOUT_MS;
}

/** Validates the `result` of a successful reply against the method's result schema. */
export function parseBridgeResult<M extends CoreToMainMethod>(
  direction: 'core-to-main',
  method: M,
  result: unknown,
): z.ZodSafeParseResult<BridgeResult<M>>;
export function parseBridgeResult<M extends MainToCoreMethod>(
  direction: 'main-to-core',
  method: M,
  result: unknown,
): z.ZodSafeParseResult<MainCallResult<M>>;
export function parseBridgeResult(
  direction: 'core-to-main' | 'main-to-core',
  method: string,
  result: unknown,
): z.ZodSafeParseResult<unknown> {
  const table: Record<string, CallSpec> =
    direction === 'core-to-main' ? CORE_TO_MAIN_CALLS : MAIN_TO_CORE_CALLS;
  const spec = table[method];
  if (!spec) return z.never().safeParse(result);
  return spec.result.safeParse(result);
}
