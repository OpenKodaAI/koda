import type {
  AuditRow,
  SecretKind,
  SecretOwnerKind,
  SecretRef,
  SecureFormField,
  SecureFormTarget,
  TrustedFolder,
  VaultState,
  VaultStatus,
} from '@koda/contracts/entities/vault';
import type { Id } from '@koda/contracts/ids';
import type {
  BridgeParams,
  BridgeResult,
  CoreToMainMethod,
  DropIdentity,
} from '@koda/contracts/host-bridge';
import type { Principal } from '@koda/contracts/principal';
import type { KodaInputs, KodaOutputs } from '@koda/contracts/rpc';
import type { CoveredValue } from '@koda/contracts/security/covered-rows';
import type { WriteTx } from '../db';

/**
 * Ports of `core/secrets` (L03 §3.1). The module needs the HostBridge (main's `safeStorage`,
 * `os.confirm`, the clipboard, `os.openExternal`) and a key wrapper; it offers the vault, the
 * secret store, the Secure Form, the redactor, folder trust, path grants, the audit list and the
 * child-environment builder. Only an in-Core resolution, an invocation-bound answer and the
 * `secrets.reveal` path can return a secret value.
 */

// ---------------------------------------------------------------------------------------------
// Needed

/** The Core → main calls this module makes (L01 §3.6). Structurally the API's `HostBridge`. */
export interface SecretsHostBridge {
  call<M extends CoreToMainMethod>(method: M, params: BridgeParams<M>): Promise<BridgeResult<M>>;
}

/** Wraps the data key with the OS secret store (L03 §5.1). Structurally the API's `KeyWrapper`. */
export interface VaultKeyWrapper {
  backend(): Promise<{ backend: string; asyncAvailable: boolean }>;
  wrap(key: string): Promise<string>;
  /** Fails `vault.unreadable` when `wrapped` was not made by this wrapper. */
  unwrap(wrapped: string): Promise<string>;
}

// ---------------------------------------------------------------------------------------------
// Offered: the RPC facade (one member per procedure of `vaultContract`)

type In<N extends keyof KodaInputs, P extends keyof KodaInputs[N]> = KodaInputs[N][P];
type Out<N extends keyof KodaOutputs, P extends keyof KodaOutputs[N]> = KodaOutputs[N][P];

export interface FormAccess {
  authorizeForm(
    formId: string,
    clientId: string,
    target: SecureFormTarget & { probe?: boolean },
  ): string | undefined;
}

/** What `core/api/routes/secrets.ts` calls. Every member awaits the vault's boot step first. */
export interface SecretsApi extends FormAccess {
  vaultStatus(): Promise<Out<'vault', 'status'>>;
  vaultSetup(input: In<'vault', 'setup'>, p: Principal): Promise<Out<'vault', 'setup'>>;
  vaultUnlock(input: In<'vault', 'unlock'>, p: Principal): Promise<Out<'vault', 'unlock'>>;
  vaultSetRecoveryPassphrase(
    input: In<'vault', 'setRecoveryPassphrase'>,
    p: Principal,
  ): Promise<Out<'vault', 'setRecoveryPassphrase'>>;
  vaultRekey(input: In<'vault', 'rekey'>, p: Principal): Promise<Out<'vault', 'rekey'>>;
  vaultReset(input: In<'vault', 'reset'>, p: Principal): Promise<Out<'vault', 'reset'>>;
  listSecrets(input: In<'secrets', 'list'>): Promise<Out<'secrets', 'list'>>;
  setSecret(input: In<'secrets', 'set'>, p: Principal): Promise<Out<'secrets', 'set'>>;
  deleteSecret(input: In<'secrets', 'delete'>, p: Principal): Promise<Out<'secrets', 'delete'>>;
  setAllowOnHosts(
    input: In<'secrets', 'setAllowOnHosts'>,
    p: Principal,
  ): Promise<Out<'secrets', 'setAllowOnHosts'>>;
  revealSecret(input: In<'secrets', 'reveal'>, p: Principal): Promise<Out<'secrets', 'reveal'>>;
  copySecret(input: In<'secrets', 'copy'>, p: Principal): Promise<Out<'secrets', 'copy'>>;
  createForm(
    input: In<'secrets', 'createForm'>,
    p: Principal,
    clientId?: string,
  ): Promise<Out<'secrets', 'createForm'>>;
  submitForm(
    input: In<'secrets', 'submitRequested'>,
    p: Principal,
    clientId?: string,
  ): Promise<Out<'secrets', 'submitRequested'>>;
  cancelForm(
    input: In<'secrets', 'cancelRequested'>,
    p: Principal,
    clientId?: string,
  ): Promise<Out<'secrets', 'cancelRequested'>>;
  trustFolder(input: In<'folders', 'trust'>, p: Principal): Promise<Out<'folders', 'trust'>>;
  untrustFolder(input: In<'folders', 'untrust'>, p: Principal): Promise<Out<'folders', 'untrust'>>;
  listFolders(): Promise<Out<'folders', 'list'>>;
  listAudit(input: In<'audit', 'list'>): Promise<Out<'audit', 'list'>>;
}

// ---------------------------------------------------------------------------------------------
// Offered: internal ports (L03 §3.1)

/** The vault state as other modules see it (L03 §4.1). */
export interface VaultInfo {
  /** Resolves once the boot step (unwrap or first-key creation) has run. */
  ready(): Promise<void>;
  state(): VaultState;
  status(): Promise<VaultStatus>;
  /** Runs `fn` after every transition to `unlocked`. Returns an unsubscribe function. */
  onUnlocked(fn: () => void): () => void;
  /**
   * §5.14 write protocol, step 1 (awaited before the owner's `db.write`): takes the covered-write
   * mutex and returns the ticket `rowMac` signs with. Fails `vault.locked` / `vault.unavailable`
   * while not unlocked, and `vault.locked` with `params.reason = 'anchor_unavailable'` when main
   * does not answer the anchor call within 2 s (narrowings then take the overlay path).
   */
  prepareCovered(changes: readonly CoveredChange[]): Promise<CoveredTicket>;
  /**
   * Inside the owner's `db.write`: the MAC of one announced row at version `E+1`, written with the
   * next `guardrail_state` in the same transaction. Fails `db.conflict` when the stored epoch is no
   * longer the ticket's (the command retries).
   */
  rowMac(table: string, key: string, canonical: Buffer, tx: WriteTx, ticket: unknown): string;
  /**
   * True when `mac` verifies for the row **and** its version is the one this process verified at
   * load or signed since (adv-m3 tools #2); false before the first load.
   */
  verifyRowMac(table: string, key: string, canonical: Buffer, mac: string): boolean;
  /**
   * Decisions' read of a stored covered row (adv-m3 tools #2): overlay applied, MAC and version
   * verified, else read as its reset (a `default` row: the narrower of found, default and the last
   * verified value; a grant: `null`). `null`: the row grants nothing now.
   */
  effectiveCovered(
    table: string,
    row: Readonly<Record<string, CoveredValue>>,
  ): Record<string, CoveredValue> | null;
  /** An absent row read as its default (`row`), narrowed by any overlay row naming its key. */
  absentCovered(
    table: string,
    row: Readonly<Record<string, CoveredValue>>,
  ): Record<string, CoveredValue> | null;
  /**
   * Rows of `table` this process verified or signed that are gone now (adv-m3 round 2 tools N9),
   * at their last verified values; finding any caps at `ask` and re-runs the load.
   */
  missingCovered(table: string): Record<string, CoveredValue>[];
  /** For a change set with no signed row (deletes only, `guardrail_state` only). */
  applyCovered(tx: WriteTx, ticket: unknown): void;
  /** §5.14 item 1: a narrowing of a covered column in the overlay, in the caller's transaction. */
  narrowCovered(
    tx: WriteTx,
    table: string,
    key: string,
    column: string,
    value: CoveredValue,
    by: Principal,
  ): void;
  /** §5.14 item 1: a revocation or system delete in the overlay (`col = '*'`). */
  revokeCovered(tx: WriteTx, table: string, key: string, by: Principal): void;
}

/** The covered-write ticket (opaque; passed back to `rowMac` / `applyCovered`). */
export interface CoveredTicket {
  readonly epoch: number;
}

export interface CoveredChange {
  table: string;
  key: string;
  op: 'insert' | 'update' | 'delete';
  values?: Record<string, unknown>;
}

export interface ClaimOptions {
  /** `allowed_origins` of the claimed refs (exact origins, L03 §5.4); omitted = unchanged. */
  allowedOrigins?: readonly string[];
}

export interface ResolveOptions {
  agentId?: string;
  /** The origin the value is about to be sent to (`https://api.example.com`). */
  targetOrigin?: string;
}

/** Secret use by other modules (L03 §3.1). Values are decrypted at the point of use only. */
export interface SecretStore extends FormAccess {
  /** Decrypts `ref` for use now; enforces the §5.4 binding; primes the redactor with the value. */
  resolve(ref: SecretRef, options?: ResolveOptions): string;
  /** As `resolve`, keyed by env name; the values are also primed into the child's scope. */
  resolveForSpawn(
    refs: Record<string, SecretRef>,
    options: { childId: string },
  ): Record<string, string>;
  /** The `token` that Koda keeps for a service of this computer (L03 §5.3). */
  computerToken(ownerId: string): SecretRef | undefined;
  /** Stores it. The one before is replaced in the same step. Throws while the vault is locked. */
  setComputerToken(ownerId: string, value: string): SecretRef;
  /**
   * Stores the token that the Core of a host shares with this desktop (L24b §5.13). `token` is the
   * id that the row of the host has now, and its value is replaced.
   */
  setLinkToken(host: { id: string; name: string; token: string | null }, value: string): SecretRef;
  /** Deletes every secret of an owner in the owner's transaction (L03 §5.3). Returns the count. */
  deleteOwned(
    tx: WriteTx,
    ownerKind: SecretOwnerKind,
    ownerId: string,
    principal: Principal,
    /** References that the owner still uses. */
    keep?: readonly string[],
  ): number;
  /**
   * Binds the refs of a submitted `ui` form to their owner (L03 §5.4) and, with
   * `allowedOrigins`, to the origins the owner sends them to, in the owner's transaction.
   */
  claimForm(
    tx: WriteTx,
    formId: string,
    owner: { ownerKind: SecretOwnerKind; ownerId: string },
    options?: ClaimOptions,
  ): Record<string, SecretRef>;
  /** The refs of a submitted `ui` form, without claiming them (provider key test). */
  peekForm(formId: string): Record<string, SecretRef>;
  /**
   * Binds the owner's secrets that have no destination yet (`allowed_origins IS NULL`, written
   * before L03 §5.4 binding existed for them) to `allowedOrigins`, in the owner's transaction.
   * A bound secret is never re-bound here. Returns how many rows it bound.
   */
  bindUnbound(
    tx: WriteTx,
    owner: { ownerKind: SecretOwnerKind; ownerId: string },
    allowedOrigins: readonly string[],
  ): number;
}

/**
 * Metadata of a stored secret, never its value (L04 §2.2 `masked`, M2 breakdown §6 Q17): the hint
 * computed when the value was stored and whether a send could resolve it now. Offered to owners
 * that show a secret's state (L04 providers).
 */
export interface SecretInfo {
  /** The hint stored with the value (`sk-ant-…4f2a`), or `null`. */
  hint(secretId: string): string | null;
  /** `locked` while the vault cannot decrypt; `missing` when the row is gone or not readable. */
  health(secretId: string): 'ok' | 'missing' | 'locked';
  /** Runs `fn` after every transition to `unlocked` (L03 AC 58); returns the unsubscribe. */
  onUnlocked(fn: () => void): () => void;
}

/** What a desktop lent to the runs of this host Core (L24b §5.10). Only in memory. */
export interface HeldSecrets {
  /** Adds the values to the share of a run. A value of the same reference is replaced. */
  lend(
    runId: string,
    values: readonly { ref: string; value: string; expiresAt?: number | undefined }[],
  ): void;
  /** Whether the run has a value that still works. */
  has(runId: string, ref: string): boolean;
  /** The run has ended. Its values are wiped ten minutes later. */
  drop(runId: string): void;
  /** Wipes everything now. */
  close(): void;
  onLent(listener: (runId: string) => void): () => void;
}

export interface RedactResult {
  text: string;
  /** Number of replacements made. */
  hits: number;
}

export interface RedactorStream {
  /** Redacted text that is safe to emit now; the tail may be held back until the next chunk. */
  push(chunk: string): string;
  /** Flushes and redacts what was held back. */
  end(): string;
}

/** L03 §5.6: exact values (layer 1) and known token patterns (layer 2). */
export interface SecretRedactor {
  redact(text: string): RedactResult;
  /** Deep copy of a JSON-like value with every string redacted (log fields, event payloads). */
  redactValue<T>(value: T): T;
  stream(scopeId: string): RedactorStream;
  containsSecret(text: string): boolean;
  /** Adds exact values for one scope (a child process, a browser page). */
  prime(scopeId: string, values: readonly string[], label?: string): void;
  release(scopeId: string): void;
  /** Adds or replaces the values of one vault secret (`login`: password and TOTP seed only). */
  addSecret(secretId: string, label: string, kind: SecretKind, value: string): void;
  removeSecret(secretId: string): void;
  /** Longest exact value held (the stream hold-back is this minus one). */
  maxSecretLength(): number;
}

/** L03 §5.13, consumed by L10 (agent dirs), L20 (projects) and sessions. */
export interface FolderTrust {
  isTrusted(path: string): boolean;
  /** The project config files of a folder that is not trusted yet: its question names them. */
  configFiles(path: string): Promise<string[]>;
  list(): TrustedFolder[];
}

export interface PathGrantTarget {
  /** Realpath of the picked or dropped file or directory. */
  path: string;
  kind: 'file' | 'directory';
  identity?: DropIdentity;
}

/** L03 §5.8 path grants: 128-bit tokens, bound to the client, single use, valid 10 min. */
export interface PathGrants {
  revokeClient?(clientId: string): void;
  grant(targets: readonly PathGrantTarget[], clientId: string): string[];
  /** Consumes the token; fails `path.grant_invalid`. */
  redeem(token: string, clientId: string): PathGrantTarget;
}

/** L03 §5.12 audit trail, newest first. */
export interface AuditLog {
  list(input: {
    cursor?: string | undefined;
    from?: string | undefined;
    to?: string | undefined;
  }): {
    items: AuditRow[];
    nextCursor: string | null;
  };
}

// ---------------------------------------------------------------------------------------------
// Offered: agent-origin Secure Forms (L03 §5.4 "Agent forms"; consumed by L08 `request_secret`)

export interface AgentFormRequest {
  agentId: string;
  conversationId: string;
  runId: string;
  /** The exact origin the value may be sent to (`https://api.example.com`). */
  origin: string;
  /** The agent's name for the secret (the stored label). */
  name: string;
}

export type AgentFormOutcome =
  { state: 'submitted'; ref: SecretRef } | { state: 'expired' | 'cancelled' };

/**
 * The only way a module outside `core/secrets` touches an agent form: it opens one in its own
 * transaction and waits for the outcome. Submitting binds the value to the requesting agent and
 * the target origin in the submit's transaction (§5.4 step 4); no caller writes `secrets` or
 * `secure_forms`.
 */
export interface AgentForms {
  /** The answer is available only to the original caller. No reusable secret or reference is created. */
  openOnce(
    tx: WriteTx,
    request: AgentFormRequest,
    check: () => void,
  ): {
    id: Id<'sfm'>;
    field: SecureFormField;
    expiresAt: number;
    wait(
      signal: AbortSignal,
    ): Promise<{ state: 'submitted'; value: string } | { state: 'expired' | 'cancelled' }>;
  };
  open(tx: WriteTx, request: AgentFormRequest): { id: Id<'sfm'>; field: SecureFormField };
  /** Resolves once the person submits, the form expires, or `signal` stops the run. */
  wait(id: Id<'sfm'>, signal: AbortSignal): Promise<AgentFormOutcome>;
  /** L06 rows 16, 17 and 35, in the same transaction as other pending requests. */
  cancelForRun(runId: string, tx: WriteTx): number;
}

/**
 * A question that a program outside asks the person at one window: a code of a second factor, a
 * passphrase that is not stored (L24b §5.2). The answer goes to the asker and is never written.
 */
export interface QuestionForms {
  ask(question: {
    /** Only this window may answer. */
    clientId: string;
    target: SecureFormTarget;
    purposeKey: string;
    /** `required` is left to the asker: an empty answer is an answer. */
    fields: { name: string; label: string; echo: boolean }[];
  }): {
    id: Id<'sfm'>;
    expiresAt: number;
    /** By the names of the fields. Undefined when the form was closed or its time passed. */
    answer: Promise<Record<string, string> | undefined>;
    /** The asker waits no more. */
    withdraw(): void;
  };
}

/** Something that a backup allows and the current database does not (L03 §5.14, AC 39). */
export interface RestoredGrant {
  group: 'rules' | 'folders' | 'other';
  /** A name to show: a tool, a folder, the key of a setting. */
  label: string;
  /** Names the row and its values, so that what was confirmed is what comes back. */
  id: string;
}
