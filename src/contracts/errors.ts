import { M6_ERROR_CATALOGUE } from './errors-m6';
import { M7_ERROR_CATALOGUE } from './errors-m7';
import { M8_ERROR_CATALOGUE } from './errors-m8';
import { M9_ERROR_CATALOGUE } from './errors-m9';
import { M10_ERROR_CATALOGUE } from './errors-m10';
import { M11_ERROR_CATALOGUE } from './errors-m11';
import { M5_ERROR_CATALOGUE } from './errors-m5';
/**
 * The error model (L00 §4.4). Every failure crossing the contract is a `KodaError`. Codes are
 * `<module>.<reason>` and defined once by the owning document (RECONCILIATION R17); this file is
 * the catalogue. Zod-free: the renderer may import it as a value. Schema: `schemas/error.ts`.
 */

import { M4_ERROR_CATALOGUE } from './errors-m4';
import { M3_ERROR_CATALOGUE } from './errors-m3';

/**
 * code → whether a client may retry the same call unchanged. L01, L02 and L03 have their own
 * retryable column; L06, L10, L25 and L26 codes are validation or state errors and are all
 * `retryable: false` (coordinator decision, M1 breakdown §2.3). The message key of each code is
 * the code itself (`messageRef.key`); both locale files carry it.
 */
export const ERROR_CATALOGUE = {
  // L01 §3.7
  'core.unavailable': { retryable: true },
  'core.starting': { retryable: true },
  'core.shutting_down': { retryable: true },
  'core.internal': { retryable: true },
  'core.no_host': { retryable: false },
  'core.host_timeout': { retryable: true },
  'core.datadir_locked': { retryable: false },
  'core.invalid_config': { retryable: false },
  'rpc.invalid_input': { retryable: false },
  'rpc.forbidden': { retryable: false },
  'rpc.not_found': { retryable: false },
  'rpc.payload_too_large': { retryable: false },
  'rpc.rate_limited': { retryable: true },
  'rpc.timeout': { retryable: true },
  'rpc.cancelled': { retryable: false },
  'contract.incompatible': { retryable: false },
  'idempotency.conflict': { retryable: false },
  'devattach.refused': { retryable: false },
  // L02 §3.1
  'db.newer_than_app': { retryable: false },
  'db.migration_tampered': { retryable: false },
  'db.migration_failed': { retryable: false },
  'db.conflict': { retryable: false },
  'db.corrupt': { retryable: false },
  'db.readonly': { retryable: true },
  'db.busy': { retryable: true },
  'db.sqlite_too_old': { retryable: false },
  'storage.disk_full': { retryable: true },
  'storage.workspace_full': { retryable: false },
  'storage.invalid_destination': { retryable: false },
  'storage.blob_missing': { retryable: false },
  'storage.blob_corrupt': { retryable: false },
  /** Another restore, import or wipe runs, or a committed swap waits for the restart (§4.4). */
  'storage.busy': { retryable: false },
  'export.invalid_archive': { retryable: false },
  'import.newer_than_app': { retryable: false },
  'import.schema_mismatch': { retryable: false },
  // L03 §3.3 (M1 part; row MAC, SSRF, host vault and agent-form codes come with their milestones)
  'vault.locked': { retryable: true },
  'vault.unavailable': { retryable: false },
  'vault.invalid_state': { retryable: false },
  'vault.unreadable': { retryable: false },
  'vault.wrong_passphrase': { retryable: false },
  'vault.weak_passphrase': { retryable: false },
  'secret.not_found': { retryable: false },
  'secret.in_use': { retryable: false },
  'secret.not_revealable': { retryable: false },
  'secret.too_large': { retryable: false },
  'secret.origin_mismatch': { retryable: false },
  'secret.wrong_agent': { retryable: false },
  /** `request_secret` from a tainted run (L03 §5.4); thrown from M3, declared now. */
  'secret.request_tainted': { retryable: false },
  'secure_form.not_found': { retryable: false },
  'secure_form.expired': { retryable: false },
  'secure_form.answered': { retryable: false },
  'folder.forbidden': { retryable: false },
  'folder.untrusted': { retryable: false },
  'fs.not_found': { retryable: false },
  'net.blocked_scheme': { retryable: false },
  'env.secret_name': { retryable: false },
  'path.grant_invalid': { retryable: false },
  // L06 §3 (M1: conversations only)
  'conversation.not_found': { retryable: false },
  'conversation.kind_unsupported': { retryable: false },
  /** A run is active (L06 §3); thrown from M3, declared now for the M1 procedure comments. */
  'conversation.busy': { retryable: false },
  // L04 §6 (R17: L04 is the catalogue entry of every `provider.*` code). `model.unavailable` is
  // Koda's own check before a call; `provider.model_unavailable` is the vendor's refusal.
  'model.unavailable': { retryable: false },
  'provider.rate_limited': { retryable: true },
  'provider.overloaded': { retryable: true },
  'provider.timeout': { retryable: true },
  'provider.unreachable': { retryable: true },
  'provider.local_unreachable': { retryable: true },
  /** Retried once (L04 §6 "yes (once)"); the retry loop caps it, the code is retryable. */
  'provider.bad_response': { retryable: true },
  'provider.auth_failed': { retryable: false },
  'provider.billing': { retryable: false },
  'provider.usage_limit': { retryable: false },
  'provider.invalid_url': { retryable: false },
  'provider.insecure_url': { retryable: false },
  'provider.model_unavailable': { retryable: false },
  /** `providers.profile`/`modelUsage`/`setModelEnabled` for an unknown model id (L04 §3). */
  'provider.model_not_found': { retryable: false },
  'provider.context_overflow': { retryable: false },
  'provider.content_filtered': { retryable: false },
  'provider.no_model': { retryable: false },
  /** L04 §6 leaves the column "—"; not retryable (breakdown §2.3, R99). */
  'provider.catalogue_invalid': { retryable: false },
  'provider.pull_failed': { retryable: false },
  'provider.subscription_unsupported': { retryable: false },
  'provider.plan_invalid': { retryable: false },
  'provider.name_taken': { retryable: false },
  'provider.label_taken': { retryable: false },
  'provider.not_found': { retryable: false },
  'provider.not_removable': { retryable: false },
  'provider.in_use': { retryable: false },
  'provider.override_invalid': { retryable: false },
  'provider.not_local': { retryable: false },
  /** `updateConnection` moving a stored API key to another origin: re-enter the key (L04 §7). */
  'provider.key_origin_changed': { retryable: false },
  /** A §5.12 cap (connections, credentials, enabled models); `params.limit` names it (R99). */
  'provider.limit_reached': { retryable: false },
  // L10 §3
  'agent.not_found': { retryable: false },
  'agent.invalid': { retryable: false },
  'agent.name_taken': { retryable: false },
  'agent.limit_reached': { retryable: false },
  'agent.is_lead': { retryable: false },
  'agent.invalid_transition': { retryable: false },
  'agent.archived': { retryable: false },
  'agent.confirm_mismatch': { retryable: false },
  'agent.busy': { retryable: false },
  'agent.version_not_found': { retryable: false },
  'agent.no_model': { retryable: false },
  'template.not_found': { retryable: false },
  'template.name_taken': { retryable: false },
  'template.limit_reached': { retryable: false },
  /** Named by L10 `agents.update` (outputDir/extraDirs) and L13; no §3 table defines it yet. */
  'storage.invalid_dir': { retryable: false },
  // L25 §3
  'inbox.snooze_range': { retryable: false },
  // L26 §3
  'settings.unknown_key': { retryable: false },
  'settings.invalid_value': { retryable: false },
  'settings.forbidden': { retryable: false },
  'settings.precondition': { retryable: false },
  'shortcut.reserved': { retryable: false },
  'shortcut.invalid': { retryable: false },
  'shortcut.conflict': { retryable: false },
  'profile.invalid_name': { retryable: false },
  'profile.invalid_email': { retryable: false },
  // M3: L06, L07, L08, L09, L03 (net, row MAC), L22
  ...M3_ERROR_CATALOGUE,
  ...M4_ERROR_CATALOGUE,
  ...M5_ERROR_CATALOGUE,
  ...M6_ERROR_CATALOGUE,
  ...M7_ERROR_CATALOGUE,
  ...M8_ERROR_CATALOGUE,
  ...M9_ERROR_CATALOGUE,
  ...M10_ERROR_CATALOGUE,
  ...M11_ERROR_CATALOGUE,
} as const satisfies Record<string, { retryable: boolean }>;

export type KodaErrorCode = keyof typeof ERROR_CATALOGUE;

export type MessageParams = Record<string, string | number>;

/** A translatable message: the client renders `key` with `params` (L00 §4.5). */
export interface MessageRef {
  key: string;
  params?: MessageParams;
}

/** The serialised form of a `KodaError`, as it crosses every boundary. */
export interface KodaErrorData {
  code: string;
  retryable: boolean;
  message: MessageRef;
  /** Developer text; never shown raw, never contains secrets or input values. */
  detail?: string;
  cause?: { code: string };
}

export interface KodaErrorOptions {
  params?: MessageParams;
  detail?: string;
  cause?: { code: string };
  /** Overrides the catalogue default. */
  retryable?: boolean;
}

export function isKnownErrorCode(code: string): code is KodaErrorCode {
  return Object.hasOwn(ERROR_CATALOGUE, code);
}

/**
 * A catalogued failure. Extends `Error` for stack traces, so the structured message lives in
 * `messageRef` on the instance and in `message` on the serialised form (`toJSON()`).
 */
export class KodaError extends Error {
  readonly code: KodaErrorCode;
  readonly retryable: boolean;
  readonly messageRef: MessageRef;
  readonly detail: string | undefined;
  override readonly cause: { code: string } | undefined;

  constructor(code: KodaErrorCode, options: KodaErrorOptions = {}) {
    super(options.detail ? `${code}: ${options.detail}` : code);
    this.name = 'KodaError';
    this.code = code;
    this.retryable = options.retryable ?? ERROR_CATALOGUE[code].retryable;
    this.messageRef = options.params ? { key: code, params: options.params } : { key: code };
    this.detail = options.detail;
    this.cause = options.cause;
  }

  toJSON(): KodaErrorData {
    const data: KodaErrorData = {
      code: this.code,
      retryable: this.retryable,
      message: this.messageRef,
    };
    if (this.detail !== undefined) data.detail = this.detail;
    if (this.cause !== undefined) data.cause = this.cause;
    return data;
  }

  /** Rebuilds an error received over the wire. Unknown codes become `core.internal`. */
  static fromJSON(data: KodaErrorData): KodaError {
    if (!isKnownErrorCode(data.code)) {
      return new KodaError('core.internal', { detail: `unknown error code ${data.code}` });
    }
    const options: KodaErrorOptions = { retryable: data.retryable };
    if (data.message.params) options.params = data.message.params;
    if (data.detail !== undefined) options.detail = data.detail;
    if (data.cause !== undefined) options.cause = data.cause;
    return new KodaError(data.code, options);
  }
}

export function isKodaError(value: unknown): value is KodaError {
  return value instanceof KodaError;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Duck-typed check for `KodaErrorData` (used where Zod is not available, e.g. the renderer). */
export function isKodaErrorData(value: unknown): value is KodaErrorData {
  if (!isRecord(value) || !isRecord(value['message'])) return false;
  return (
    typeof value['code'] === 'string' &&
    typeof value['retryable'] === 'boolean' &&
    typeof value['message']['key'] === 'string'
  );
}

/**
 * Converts anything a client caught into a `KodaError`. oRPC carries the serialised error in
 * `ORPCError.data`; transport failures become `core.unavailable`.
 */
export function toKodaError(error: unknown): KodaError {
  if (error instanceof KodaError) return error;
  if (isRecord(error) && isKodaErrorData(error['data'])) return KodaError.fromJSON(error['data']);
  if (error instanceof Error && error.name === 'AbortError') {
    return new KodaError('core.unavailable', { detail: error.message });
  }
  return new KodaError('core.internal', {
    detail: error instanceof Error ? error.message : String(error),
  });
}
