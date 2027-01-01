import type { Principal } from './principal';

/**
 * Per-procedure metadata (L01 §3.2): the types, defaults and helpers, zod-free so every client can
 * read them. The map of every procedure is `rpc/meta.ts`; a contract test keeps its keys equal to
 * the procedure paths of the `contract` router (`rpc/index.ts`). Contract files import from here;
 * `meta.ts` re-exports this file.
 *
 * Only `kind`, `access`, `since` (and `scope` when not local-only) are required; every other field
 * has the default listed on it, applied by `resolveMeta`. Readers that need a default use
 * `resolveMeta(m)` rather than reading the optional field.
 */
export type ProcedureKind = 'query' | 'command' | 'stream';
export type ProcedureAccess = 'local-only' | 'remote-allowed' | 'remote-with-approval';

/** Device scopes (L24 §5.6): the scope a remote principal must hold to call the procedure. */
export type DeviceScope = 'read' | 'chat' | 'approve' | 'manage' | 'observe';
export const DEVICE_SCOPES: readonly DeviceScope[] = [
  'read',
  'chat',
  'approve',
  'manage',
  'observe',
];

/** Strictness order of L01 §3.2: `local-only` > `remote-with-approval` > `remote-allowed`. */
export const ACCESS_STRICTNESS: Readonly<Record<ProcedureAccess, number>> = {
  'remote-allowed': 0,
  'remote-with-approval': 1,
  'local-only': 2,
};

/** True when `tag` is at least as strict as `base` (an `accessFor` result must be, §5.9). */
export function isAtLeastAsStrict(tag: ProcedureAccess, base: ProcedureAccess): boolean {
  return ACCESS_STRICTNESS[tag] >= ACCESS_STRICTNESS[base];
}

/**
 * Input- or state-dependent tightening (L01 §3.2, §5.9). Pure. `input` is the parsed input,
 * `stored` the row the owner supplies through its `loadForAccess(input)` port (undefined when the
 * owner has none). Must return a tag at least as strict as `access`; a weaker one is a contract
 * bug and the middleware fails closed with `rpc.forbidden`.
 */
export type AccessFor = (input: unknown, stored: unknown, principal: Principal) => ProcedureAccess;

/** Change-feed topics a query depends on, in the L01 §5.8 grammar (topics.ts). Pure. */
export type TopicsFor = (input: unknown) => readonly string[];

/**
 * Declares a typed `accessFor`. The middleware calls it only with input already parsed by the
 * procedure's schema and with the owner's `loadForAccess` result, so the parameter types hold.
 */
export function defineAccessFor<I, S = undefined>(
  fn: (input: I, stored: S, principal: Principal) => ProcedureAccess,
): AccessFor {
  return fn as AccessFor;
}

/**
 * Per-input device scope (L24 §5.6): the scope a remote principal must hold for **this** input,
 * replacing the static `scope` for the check. Pure; called only with parsed input. The static
 * `scope` stays the least scope that can reach the procedure at all, so `scopeFor` returns `scope`
 * or a stricter one (L26: a device writes its own device-scope keys with any scope, workspace keys
 * need `manage`). Not consulted for `local-desktop`, `host:` or `agent:` principals.
 */
export type ScopeFor = (input: unknown, principal: Principal) => DeviceScope;

/** Declares a typed `scopeFor`; called only with parsed input. */
export function defineScopeFor<I>(fn: (input: I, principal: Principal) => DeviceScope): ScopeFor {
  return fn as ScopeFor;
}

/** Declares a typed `topics` function; called only with parsed input. */
export function defineTopics<I>(fn: (input: I) => readonly string[]): TopicsFor {
  return fn as TopicsFor;
}

interface ProcedureMetaFields {
  kind: ProcedureKind;
  /** Contract `<major>.<minor>` that introduced the procedure (capability check, §5.9). */
  since: string;
  /** Default: absent (no tightening). */
  accessFor?: AccessFor;
  /** Default: absent (the static `scope` applies to every input). Only with a `scope`. */
  scopeFor?: ScopeFor;
  /** Default: no topics. Queries list what invalidates them (L30). */
  topics?: TopicsFor;
  /** Default: `true` for queries and streams, `false` for commands. A command may be retried without a key. */
  idempotent?: boolean;
  /**
   * Default `false`. Input and output never logged, never in `detail` or traces, and never stored
   * outside the vault: no `idempotency_keys` row, no input hash (L01 §5.10; the list is L03 §3).
   */
  sensitive?: boolean;
  /**
   * Default `false`. The command's `idempotencyKey` names a domain run that the handler reconciles
   * itself (L10 §5.10: the onboarding run of `onboarding.createTeam`); a repeat with another input
   * is the next step of that run, not a conflict, so the Core's idempotency store is not used.
   */
  ownsIdempotencyKey?: boolean;
  /** Default `false`. The query runs on a read-only worker connection (L02 §5.3). */
  heavy?: boolean;
  /** Default `false`. The command is still accepted while the Core is `draining` (L01 §4.2). */
  allowedWhileDraining?: boolean;
  /**
   * Default `false`. The command still runs when the disk state is `critical` and the database is
   * read-only: it stops or narrows something, or frees space (L02 §5.12 exempt set). Commands only.
   */
  allowedAtCriticalDisk?: boolean;
  /**
   * Default `false`. The handler asks main for a native confirmation (HostBridge `os.confirm`,
   * L03 §3) and proceeds only on Yes, so its `timeoutMs` covers the user's answer. Commands only.
   */
  nativeConfirm?: boolean;
  /** L24 §3.4. Never accept approval on the requesting device, even if opted in. */
  desktopApprovalOnly?: boolean;
  /** Default `META_DEFAULTS.maxInputBytes` (1 MiB); above it the call fails `rpc.payload_too_large`. */
  maxInputBytes?: number;
  /** Server-side deadline. Default: queries 30 000, commands 60 000, streams none. */
  timeoutMs?: number;
  /** Member of the frozen subset, exempt from the contract-version check (§5.9). Default: absent. */
  frozen?: 'system.v1';
  /** The only procedures a `pairing` principal may call name it here (§5.9). Default: absent. */
  principals?: readonly 'pairing'[];
}

/** A non-`local-only` procedure must name the device scope that covers it (L01 §3.2, §10.10). */
export type ProcedureMeta = ProcedureMetaFields &
  (
    | { access: 'local-only'; scope?: never }
    | { access: 'remote-allowed' | 'remote-with-approval'; scope: DeviceScope }
  );

export const META_DEFAULTS = {
  maxInputBytes: 1_048_576,
  timeoutMs: { query: 30_000, command: 60_000, stream: null },
} as const;

/** `timeoutMs` of a procedure that waits for the user in a native dialog or confirm. */
export const USER_WAIT_TIMEOUT_MS = 600_000;

/** Device scopes a `scopeFor` may return for a given static `scope`: the same or `manage`. */
export function isScopeAtLeast(next: DeviceScope, base: DeviceScope): boolean {
  return next === base || next === 'manage';
}

/** `ProcedureMeta` with every default applied. */
export interface ResolvedProcedureMeta {
  kind: ProcedureKind;
  access: ProcedureAccess;
  scope: DeviceScope | null;
  since: string;
  accessFor: AccessFor | null;
  scopeFor: ScopeFor | null;
  topics: TopicsFor;
  idempotent: boolean;
  sensitive: boolean;
  ownsIdempotencyKey: boolean;
  heavy: boolean;
  allowedWhileDraining: boolean;
  allowedAtCriticalDisk: boolean;
  nativeConfirm: boolean;
  desktopApprovalOnly: boolean;
  maxInputBytes: number;
  timeoutMs: number | null;
  frozen: 'system.v1' | null;
  principals: readonly 'pairing'[];
}

const NO_TOPICS: TopicsFor = () => [];

export function resolveMeta(m: ProcedureMeta): ResolvedProcedureMeta {
  return {
    kind: m.kind,
    access: m.access,
    scope: m.scope ?? null,
    since: m.since,
    accessFor: m.accessFor ?? null,
    scopeFor: m.scopeFor ?? null,
    topics: m.topics ?? NO_TOPICS,
    idempotent: m.idempotent ?? m.kind !== 'command',
    sensitive: m.sensitive ?? false,
    ownsIdempotencyKey: m.ownsIdempotencyKey ?? false,
    heavy: m.heavy ?? false,
    allowedWhileDraining: m.allowedWhileDraining ?? false,
    allowedAtCriticalDisk: m.allowedAtCriticalDisk ?? false,
    nativeConfirm: m.nativeConfirm ?? false,
    desktopApprovalOnly: m.desktopApprovalOnly ?? false,
    maxInputBytes: m.maxInputBytes ?? META_DEFAULTS.maxInputBytes,
    timeoutMs: m.timeoutMs ?? META_DEFAULTS.timeoutMs[m.kind],
    frozen: m.frozen ?? null,
    principals: m.principals ?? [],
  };
}
