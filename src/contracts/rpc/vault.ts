import { oc } from '@orpc/contract';
import * as z from 'zod';
import {
  AbsolutePathSchema,
  AllowedOriginsSchema,
  AuditRowSchema,
  PassphraseSchema,
  SECURE_FORM_MAX_FIELDS,
  SecretIdSchema,
  ClientSecretKindSchema,
  SecretLabelSchema,
  SecretMetaSchema,
  SecretOwnerIdSchema,
  ClientSecretOwnerKindSchema,
  SecretOwnerKindSchema,
  SecretRefSchema,
  SecretValueSchema,
  SecureFormFieldNameSchema,
  SecureFormFieldsSchema,
  SecureFormIdSchema,
  SecureFormTargetSchema,
  TrustedFolderSchema,
  VaultStatusSchema,
} from '../entities/vault';
import { USER_WAIT_TIMEOUT_MS, defineTopics, type ProcedureMeta } from '../procedure-meta';
import { CursorSchema, OkResultSchema, commandInput, commandResult, page } from './common';

/**
 * L03 M1 procedures (breakdown §2.2): `vault.*`, `secrets.*`, `folders.*`, `audit.list`. Access,
 * `sensitive` and `idempotent` follow L03 §3, which wins over the breakdown table. Deferred:
 * `media.*` (M4, with the media proxy), `links.preview` and
 * `frames.register` (M4).
 *
 * Sensitive procedures (L03 §3: input or output carries a secret value or a passphrase) never write
 * `idempotency_keys` and ignore an `idempotencyKey`; their inputs still accept one so a client that
 * sends it is not refused (AC 46).
 */

const IsoTime = z.iso.datetime();
const NoInput = z.strictObject({});
const Count = z.number().int().min(0);

// ---------------------------------------------------------------------------------------------
// vault.*

/** §3 `vault.status`, §4.1. Errors: none. */
const status = oc.input(NoInput).output(VaultStatusSchema);

/**
 * §3 `vault.setup`, §4.1, §5.1–5.2: first key, or from `unlocked` a re-wrap of the current key
 * (change passphrase, switch method). Errors: `vault.unavailable`, `vault.weak_passphrase`,
 * `vault.invalid_state` (from `locked` or `unreadable`).
 */
const setup = oc
  .input(
    z.discriminatedUnion('method', [
      commandInput({ method: z.literal('safe-storage') }),
      commandInput({ method: z.literal('passphrase'), passphrase: PassphraseSchema }),
    ]),
  )
  .output(OkResultSchema);

/**
 * §3 `vault.unlock`, §4.1, §5.1 (5 free attempts, then 30 s doubling to 15 min). Errors:
 * `vault.wrong_passphrase`, `vault.unreadable`, `rpc.rate_limited`.
 */
const unlock = oc
  .input(
    z.union([
      commandInput({ passphrase: PassphraseSchema }),
      commandInput({ recoveryPassphrase: PassphraseSchema }),
      commandInput({ retryKeychain: z.literal(true) }),
    ]),
  )
  .output(OkResultSchema);

/** §3 `vault.setRecoveryPassphrase`, §5.2. Errors: `vault.locked`, `vault.weak_passphrase`. */
const setRecoveryPassphrase = oc
  .input(
    z.union([
      commandInput({ passphrase: PassphraseSchema }),
      commandInput({ remove: z.literal(true) }),
    ]),
  )
  .output(OkResultSchema);

/**
 * §3 `vault.rekey`, §5.2. `passphrase` is required in passphrase mode, `recoveryPassphrase` or
 * `dropRecovery` when a recovery wrap exists; the handler checks both against the vault state.
 * Errors: `vault.locked`, `vault.wrong_passphrase`, `rpc.invalid_input` (a required field missing).
 */
const rekey = oc
  .input(
    z.union([
      commandInput({
        passphrase: PassphraseSchema.optional(),
        recoveryPassphrase: PassphraseSchema.optional(),
      }),
      commandInput({ passphrase: PassphraseSchema.optional(), dropRecovery: z.literal(true) }),
    ]),
  )
  .output(commandResult(z.object({ ok: z.literal(true), rewrapped: Count })));

/**
 * §3 `vault.reset`, §4.1, §5.2 (native confirm). Only from `locked` or `unreadable`; every secret
 * becomes `orphaned`. Errors: `vault.invalid_state`.
 */
const reset = oc
  .input(commandInput({ confirm: z.literal('RESET') }))
  .output(commandResult(z.object({ orphaned: Count })));

// ---------------------------------------------------------------------------------------------
// secrets.*

/** §3 `secrets.list`: metadata only, never values. Errors: none. */
const list = oc
  .input(
    z.strictObject({
      ownerKind: SecretOwnerKindSchema.optional(),
      ownerId: SecretOwnerIdSchema.optional(),
      cursor: CursorSchema.optional(),
    }),
  )
  .output(page(SecretMetaSchema));

/**
 * §3 `secrets.set`, §5.1, §5.3: create (no `id`) or replace a value. Errors: `vault.locked`,
 * `vault.unavailable`, `vault.unreadable` (§4.1: every secret write while not unlocked),
 * `secret.too_large`, `secret.not_found`, `db.conflict` (`expectedRev`).
 */
const set = oc
  .input(
    commandInput({
      id: SecretIdSchema.optional(),
      kind: ClientSecretKindSchema,
      label: SecretLabelSchema,
      value: SecretValueSchema,
      ownerKind: ClientSecretOwnerKindSchema.optional(),
      ownerId: SecretOwnerIdSchema.optional(),
      allowedOrigins: AllowedOriginsSchema.optional(),
      expectedRev: z.number().int().min(1).optional(),
    }),
  )
  .output(commandResult(z.object({ ref: SecretRefSchema, hint: z.string().max(64).nullable() })));

/** §3 `secrets.delete`. Errors: `secret.not_found`, `secret.in_use`. */
const deleteSecret = oc.input(commandInput({ id: SecretIdSchema })).output(OkResultSchema);

/**
 * §3 `secrets.setAllowOnHosts`, §5.3. Turning it on asks for a confirmation of the system first.
 * Errors: `secret.not_found`, `secret.kind_not_host_allowed`.
 */
const setAllowOnHosts = oc
  .input(commandInput({ id: SecretIdSchema, allow: z.boolean() }))
  .output(OkResultSchema);

/**
 * §3 `secrets.reveal`, §5.3 (`local-desktop` only, native confirm, 5 per minute, audit). Errors:
 * `secret.not_found`, `secret.not_revealable`, `vault.locked`, `rpc.rate_limited`.
 */
const reveal = oc
  .input(commandInput({ id: SecretIdSchema }))
  .output(commandResult(z.object({ value: SecretValueSchema })));

/**
 * §3 `secrets.copy`, §5.3: main writes the clipboard and clears it after 60 s. Errors: as
 * `secrets.reveal`.
 */
const copy = oc.input(commandInput({ id: SecretIdSchema })).output(OkResultSchema);

/**
 * §3 `secrets.createForm`, §5.4: a `ui` form (agent forms are M3, with runs). Errors:
 * `rpc.invalid_input`.
 */
const createForm = oc
  .input(
    commandInput({
      purposeKey: z.string().min(1).max(200),
      fields: SecureFormFieldsSchema,
      target: SecureFormTargetSchema,
    }),
  )
  .output(commandResult(z.object({ requestId: SecureFormIdSchema })));

/**
 * §3 `secrets.submitRequested`, §4.2, §5.4 (local-only, R14; first answer wins). `value` is the
 * one-field shorthand. Errors: `secure_form.not_found`, `secure_form.expired`,
 * `secure_form.answered`, `vault.locked`, `secret.too_large`, `rpc.invalid_input` (field names
 * that do not match the form, a required field missing).
 */
const submitRequested = oc
  .input(
    z.union([
      commandInput({ requestId: SecureFormIdSchema, value: SecretValueSchema }),
      commandInput({
        requestId: SecureFormIdSchema,
        values: z
          .record(SecureFormFieldNameSchema, SecretValueSchema)
          .refine((v) => Object.keys(v).length <= SECURE_FORM_MAX_FIELDS, 'too many fields'),
      }),
    ]),
  )
  .output(
    commandResult(
      z.object({
        ok: z.literal(true),
        refs: z.record(SecureFormFieldNameSchema, SecretRefSchema),
      }),
    ),
  );

/**
 * §3 `secrets.cancelRequested`, §4.2: declining reveals nothing, so a device with `chat` may.
 * Errors: `secure_form.not_found`, `secure_form.answered`.
 */
const cancelRequested = oc
  .input(commandInput({ requestId: SecureFormIdSchema }))
  .output(OkResultSchema);

// ---------------------------------------------------------------------------------------------
// folders.*

export const CONFIG_FILES_MAX = 64;

/**
 * §3 `folders.trust`, §4.3, §5.13. M1 writes `mac = 'unsigned'` (row MAC is M3). Errors:
 * `folder.forbidden`, `fs.not_found`, `vault.locked`, `vault.unavailable`.
 */
const trust = oc.input(commandInput({ path: AbsolutePathSchema })).output(
  commandResult(
    z.object({
      path: AbsolutePathSchema,
      /** Project config files found, relative to `path` (§5.13), as shown in the dialog. */
      configFiles: z.array(z.string().min(1).max(4_096)).max(CONFIG_FILES_MAX),
    }),
  ),
);

/** §3 `folders.untrust`, §4.3. Never fails on vault state (§5.14 item 1). Errors: none. */
const untrust = oc.input(commandInput({ path: AbsolutePathSchema })).output(OkResultSchema);

/** Not paged in L03 §3; the bound is a guard. */
export const TRUSTED_FOLDERS_MAX = 5_000;

/** §3 `folders.list`. Errors: none. */
const listFolders = oc
  .input(NoInput)
  .output(z.object({ items: z.array(TrustedFolderSchema).max(TRUSTED_FOLDERS_MAX) }));

// ---------------------------------------------------------------------------------------------
// audit.list

/** §3 `audit.list`, §5.12: audit events newest first, `from`/`to` inclusive. Errors: none. */
const auditList = oc
  .input(
    z
      .strictObject({
        cursor: CursorSchema.optional(),
        from: IsoTime.optional(),
        to: IsoTime.optional(),
      })
      .refine(
        (i) => i.from === undefined || i.to === undefined || Date.parse(i.from) <= Date.parse(i.to),
        {
          message: '`from` is after `to`',
        },
      ),
  )
  .output(page(AuditRowSchema));

/** The L03 M1 procedures, nested as their names (merged into `rpc/index.ts` by the coordinator). */
export const vaultContract = {
  vault: { status, setup, unlock, setRecoveryPassphrase, rekey, reset },
  secrets: {
    list,
    set,
    delete: deleteSecret,
    setAllowOnHosts,
    reveal,
    copy,
    createForm,
    submitRequested,
    cancelRequested,
  },
  folders: { trust, untrust, list: listFolders },
  audit: { list: auditList },
};

// ---------------------------------------------------------------------------------------------
// Metadata (L01 §3.2)

const VAULT_TOPICS = defineTopics<unknown>(() => ['vault']);

/**
 * Metadata of every procedure in `vaultContract`. Device scopes are L24 §5.6's: `read` for the
 * remote-allowed queries, `chat` for cancelling a Secure Form. "Native confirm" (reveal, copy,
 * reset) is a handler step through HostBridge `os.confirm`; `nativeConfirm` marks it and the
 * timeout covers the user's answer. `vault.*`, deletes, revocations and cancels still run at
 * `critical` disk (L02 §5.12).
 */
export const vaultMeta = {
  'vault.status': {
    kind: 'query',
    access: 'remote-allowed',
    scope: 'read',
    since: '0.2',
    topics: VAULT_TOPICS,
  },
  'vault.setup': {
    kind: 'command',
    access: 'local-only',
    since: '0.2',
    sensitive: true,
    allowedAtCriticalDisk: true,
  },
  'vault.unlock': {
    kind: 'command',
    access: 'local-only',
    since: '0.2',
    sensitive: true,
    idempotent: true,
    allowedAtCriticalDisk: true,
  },
  'vault.setRecoveryPassphrase': {
    kind: 'command',
    access: 'local-only',
    since: '0.2',
    sensitive: true,
    allowedAtCriticalDisk: true,
  },
  'vault.rekey': {
    kind: 'command',
    access: 'local-only',
    since: '0.2',
    sensitive: true,
    allowedAtCriticalDisk: true,
  },
  'vault.reset': {
    kind: 'command',
    access: 'local-only',
    since: '0.2',
    allowedAtCriticalDisk: true,
    nativeConfirm: true,
    timeoutMs: USER_WAIT_TIMEOUT_MS,
  },
  'secrets.list': {
    kind: 'query',
    access: 'remote-allowed',
    scope: 'read',
    since: '0.2',
    topics: VAULT_TOPICS,
  },
  'secrets.set': { kind: 'command', access: 'local-only', since: '0.2', sensitive: true },
  'secrets.delete': {
    kind: 'command',
    access: 'local-only',
    since: '0.2',
    allowedAtCriticalDisk: true,
  },
  'secrets.setAllowOnHosts': {
    kind: 'command',
    access: 'local-only',
    since: '0.11',
    timeoutMs: USER_WAIT_TIMEOUT_MS,
  },
  'secrets.reveal': {
    kind: 'command',
    access: 'local-only',
    since: '0.2',
    sensitive: true,
    idempotent: true,
    nativeConfirm: true,
    timeoutMs: USER_WAIT_TIMEOUT_MS,
  },
  'secrets.copy': {
    kind: 'command',
    access: 'local-only',
    since: '0.2',
    sensitive: true,
    idempotent: true,
    nativeConfirm: true,
    timeoutMs: USER_WAIT_TIMEOUT_MS,
  },
  'secrets.createForm': { kind: 'command', access: 'local-only', since: '0.2' },
  'secrets.submitRequested': {
    kind: 'command',
    access: 'local-only',
    since: '0.2',
    sensitive: true,
  },
  'secrets.cancelRequested': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'chat',
    since: '0.2',
    allowedAtCriticalDisk: true,
  },
  'folders.trust': { kind: 'command', access: 'local-only', since: '0.2' },
  'folders.untrust': {
    kind: 'command',
    access: 'local-only',
    since: '0.2',
    allowedAtCriticalDisk: true,
  },
  'folders.list': {
    kind: 'query',
    access: 'remote-allowed',
    scope: 'read',
    since: '0.2',
    topics: VAULT_TOPICS,
  },
  'audit.list': { kind: 'query', access: 'local-only', since: '0.2' },
} as const satisfies Record<string, ProcedureMeta>;

export type VaultProcedurePath = keyof typeof vaultMeta;

/** L03 §3's list of sensitive procedures (AC 46). */
export const VAULT_SENSITIVE_PROCEDURES: readonly VaultProcedurePath[] = [
  'vault.setup',
  'vault.unlock',
  'vault.setRecoveryPassphrase',
  'vault.rekey',
  'secrets.set',
  'secrets.reveal',
  'secrets.copy',
  'secrets.submitRequested',
];
