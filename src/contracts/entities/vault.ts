import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import { PrincipalSchema } from '../schemas/principal';

/**
 * Entities of L03 (secrets and application security) at M1: vault status, secret metadata (never a
 * value), the Secure Form, trusted folders and audit rows. Zod-backed: the renderer imports types
 * only.
 */

const IsoTime = z.iso.datetime();
const MessageKey = z.string().min(1).max(200);

// ---------------------------------------------------------------------------------------------
// Secret values and passphrases (L03 §3 "sensitive")

/**
 * Marks the schemas whose data is a secret value or a passphrase. A procedure whose input or output
 * reaches one of them must be `sensitive` (L03 §3, AC 46); `carriesSecretValue` finds them.
 */
export const secretFieldRegistry = z.registry<{ secret: 'value' | 'passphrase' }>();

/** Largest secret value in UTF-8 bytes (L03 §5.1); above it the Core fails `secret.too_large`. */
export const SECRET_VALUE_MAX_BYTES = 65_536;

/**
 * A secret value as typed by the user. The 64 KiB rule is in bytes and has its own error code
 * (`secret.too_large`), so the handler checks it; the schema bound is only a guard (UTF-16 units
 * never exceed UTF-8 bytes, so every value under the byte limit passes it).
 */
export const SecretValueSchema = z
  .string()
  .max(SECRET_VALUE_MAX_BYTES * 4)
  .register(secretFieldRegistry, { secret: 'value' });

/** Minimum passphrase length (L03 §5.1); shorter fails `vault.weak_passphrase` in the handler. */
export const PASSPHRASE_MIN_CHARS = 12;
export const PASSPHRASE_MAX_CHARS = 1_024;

/**
 * A vault or recovery passphrase. Only non-empty here: the 12-character rule has its own code
 * (`vault.weak_passphrase`), and an unlock attempt must not reveal the rule by failing validation.
 */
export const PassphraseSchema = z
  .string()
  .min(1)
  .max(PASSPHRASE_MAX_CHARS)
  .register(secretFieldRegistry, { secret: 'passphrase' });

/** Every child schema of a Zod schema (wrappers, containers, unions, pipes). */
function childSchemas(schema: z.core.$ZodType): z.core.$ZodType[] {
  const def = schema._zod.def;
  switch (def.type) {
    case 'object':
      return Object.values((def as z.core.$ZodObjectDef).shape);
    case 'array':
      return [(def as z.core.$ZodArrayDef).element];
    case 'union':
      return [...(def as z.core.$ZodUnionDef).options];
    case 'intersection': {
      const d = def as z.core.$ZodIntersectionDef;
      return [d.left, d.right];
    }
    case 'record': {
      const d = def as z.core.$ZodRecordDef;
      return [d.keyType, d.valueType];
    }
    case 'tuple': {
      const d = def as z.core.$ZodTupleDef;
      return d.rest ? [...d.items, d.rest] : [...d.items];
    }
    case 'pipe': {
      const d = def as z.core.$ZodPipeDef;
      return [d.in, d.out];
    }
    case 'optional':
    case 'nullable':
    case 'default':
    case 'prefault':
    case 'nonoptional':
    case 'readonly':
    case 'catch':
      return [(def as z.core.$ZodOptionalDef).innerType];
    case 'lazy':
      return [(def as z.core.$ZodLazyDef).getter()];
    default:
      return [];
  }
}

/** True when `schema` contains a secret value or passphrase field (L03 AC 46 static test). */
export function carriesSecretValue(schema: z.core.$ZodType): boolean {
  const seen = new Set<z.core.$ZodType>();
  const stack: z.core.$ZodType[] = [schema];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    if (seen.has(next)) continue;
    seen.add(next);
    if (secretFieldRegistry.has(next)) return true;
    stack.push(...childSchemas(next));
  }
  return false;
}

// ---------------------------------------------------------------------------------------------
// References, kinds, owners (L03 §3, §5.3; L02 §2.2)

export const SECRET_REF_PATTERN = /^secret:\/\/sec_[0-9A-HJKMNP-TV-Z]{26}$/;

/** `secret://sec_<ULID>`: the only way a contract field refers to a credential (L03 §3). */
export const SecretRefSchema = z.string().max(64).regex(SECRET_REF_PATTERN);
export type SecretRef = z.infer<typeof SecretRefSchema>;

export const SecretIdSchema = idSchema('sec');
export const SecureFormIdSchema = idSchema('sfm');

/** M1 kinds (L03 §5.3); `token` joins at M9. */
export const SecretKindSchema = z.enum([
  'api-key',
  'oauth-token',
  'oauth-refresh',
  'password',
  'login',
  'ssh-key',
  'ssh-passphrase',
  'env',
  'webhook-secret',
  'link-token',
  /** A token of this computer, such as the one of the Wayland portal (L23 §5.4). */
  'token',
  'generic',
]);
export type SecretKind = z.infer<typeof SecretKindSchema>;
/** What a client may store. Only the Core writes a `token`. */
export const ClientSecretKindSchema = SecretKindSchema.exclude(['token']);

/** L02 §2.2 `secrets.owner_kind`. */
export const SecretOwnerKindSchema = z.enum([
  'provider',
  'account',
  'mcp',
  'host',
  'automation',
  'agent',
  'remote',
  'workspace',
  'computer',
]);
export type SecretOwnerKind = z.infer<typeof SecretOwnerKindSchema>;
/** What a client may name as the owner. */
export const ClientSecretOwnerKindSchema = SecretOwnerKindSchema.exclude(['computer']);

/** Owner ids are other modules' ids (`prv_…`, `hst_…`) or well-known names; never parsed here. */
export const SecretOwnerIdSchema = z.string().min(1).max(128);

/** `ok | unreadable | orphaned` (L02 §2.2, L03 §5.1–5.2). */
export const SecretStatusSchema = z.enum(['ok', 'unreadable', 'orphaned']);
export type SecretStatus = z.infer<typeof SecretStatusSchema>;

export const SECRET_LABEL_MAX = 200;
export const SecretLabelSchema = z.string().min(1).max(SECRET_LABEL_MAX);

/**
 * An origin a secret may be sent to (L03 §5.4): `scheme://host[:port]`, no path, query or userinfo;
 * a leading `*.` on the host only where the user typed it.
 */
export const SecretOriginSchema = z
  .string()
  .max(2_048)
  .regex(/^[a-z][a-z0-9+.-]*:\/\/(\*\.)?[^\s/?#@*]+$/);
export const ALLOWED_ORIGINS_MAX = 32;
export const AllowedOriginsSchema = z.array(SecretOriginSchema).max(ALLOWED_ORIGINS_MAX);

/**
 * `secrets.list` item (L03 §3): metadata only, never a value. `hint` only for `api-key` and `env`
 * (§5.3). `rev` is what a client sends back as `secrets.set { expectedRev }`.
 */
export const SecretMetaSchema = z.object({
  id: SecretIdSchema,
  kind: SecretKindSchema,
  label: SecretLabelSchema,
  hint: z.string().max(64).nullable(),
  ownerKind: SecretOwnerKindSchema.nullable(),
  ownerId: SecretOwnerIdSchema.nullable(),
  allowedOrigins: AllowedOriginsSchema.nullable(),
  requestedByAgent: idSchema('agt').nullable(),
  status: SecretStatusSchema,
  revealable: z.boolean(),
  /** A login that a browser on a host may be given for one fill (L03 §5.3). */
  allowOnHosts: z.boolean(),
  expiresAt: IsoTime.nullable(),
  lastUsedAt: IsoTime.nullable(),
  updatedAt: IsoTime,
  rev: z.number().int().min(1),
});
export type SecretMeta = z.infer<typeof SecretMetaSchema>;

// ---------------------------------------------------------------------------------------------
// Vault (L03 §3, §4.1)

export const VaultStateSchema = z.enum([
  'uninitialized',
  'unavailable',
  'locked',
  'unlocked',
  'unreadable',
]);
export type VaultState = z.infer<typeof VaultStateSchema>;

export const VaultMethodSchema = z.enum(['safe-storage', 'passphrase']);
export type VaultMethod = z.infer<typeof VaultMethodSchema>;

/** `vault.status` output. `method`, `backend`, `keyCreatedAt` are null while no key exists. */
export const VaultStatusSchema = z.object({
  state: VaultStateSchema,
  method: VaultMethodSchema.nullable(),
  /** `safeStorage.getSelectedStorageBackend()` as main reported it (Linux), else null. */
  backend: z.string().max(64).nullable(),
  recoverySet: z.boolean(),
  /** Creation time of the active data key: the outcome marker of `vault.rekey` (L03 §3). */
  keyCreatedAt: IsoTime.nullable(),
});
export type VaultStatus = z.infer<typeof VaultStatusSchema>;

// ---------------------------------------------------------------------------------------------
// Secure Form (L03 §2 `secure_forms`, §4.2, §5.4)

export const SECURE_FORM_MAX_FIELDS = 8;
/** A form expires 30 minutes after it is created (L03 §2). */
export const SECURE_FORM_TTL_MS = 30 * 60_000;

export const SecureFormFieldNameSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/);

export const SecureFormFieldSchema = z.strictObject({
  name: SecureFormFieldNameSchema,
  labelKey: MessageKey.optional(),
  label: z.string().min(1).max(SECRET_LABEL_MAX),
  /** `secret` is L08's `FormField.kind`; `text` and `otp` are stored as secrets too. */
  kind: z.enum(['secret', 'text', 'otp']),
  required: z.boolean(),
  secretKind: ClientSecretKindSchema,
});
export type SecureFormField = z.infer<typeof SecureFormFieldSchema>;

export const SecureFormFieldsSchema = z
  .array(SecureFormFieldSchema)
  .min(1)
  .max(SECURE_FORM_MAX_FIELDS)
  .refine((fields) => new Set(fields.map((f) => f.name)).size === fields.length, {
    message: 'duplicate field name',
  });

export const SecureFormOriginSchema = z.enum(['agent', 'ui']);
export const SecureFormStateSchema = z.enum(['pending', 'submitted', 'cancelled', 'expired']);
export type SecureFormState = z.infer<typeof SecureFormStateSchema>;

/** Who will claim the refs of a `ui` form (L03 §3 `secrets.createForm`). */
export const SecureFormTargetSchema = z.strictObject({
  kind: z.enum([
    'provider-credential',
    'integration-connect',
    'mcp',
    'host',
    'automation',
    'remote',
  ]),
  id: z.string().min(1).max(128).optional(),
});
export type SecureFormTarget = z.infer<typeof SecureFormTargetSchema>;

/**
 * A Secure Form as a client renders it (L03 §5.4; the `form` block of L06/L08 carries the agent
 * kind from M3). Never holds a value: answered forms expose refs only through
 * `secrets.submitRequested`'s result.
 */
export const SecureFormViewSchema = z.object({
  id: SecureFormIdSchema,
  origin: SecureFormOriginSchema,
  /** Requesting agent and conversation; null for `ui` forms. */
  agentId: idSchema('agt').nullable(),
  conversationId: idSchema('cnv').nullable(),
  /** Origins the values may be sent to; null for `ui` forms. */
  targetOrigins: AllowedOriginsSchema.nullable(),
  purposeKey: MessageKey,
  fields: SecureFormFieldsSchema,
  state: SecureFormStateSchema,
  expiresAt: IsoTime,
  createdAt: IsoTime,
  answeredAt: IsoTime.nullable(),
});
export type SecureFormView = z.infer<typeof SecureFormViewSchema>;

// ---------------------------------------------------------------------------------------------
// Folder trust (L03 §2 `trusted_folders`, §4.3, §5.13)

export const PATH_MAX_BYTES = 4_096;

function utf8Length(value: string): number {
  return new TextEncoder().encode(value).length;
}

/** POSIX `/…`, Windows `C:\…` or `C:/…`, or a UNC `\\server\share…` path. */
function isAbsolutePath(value: string): boolean {
  return /^\//.test(value) || /^[A-Za-z]:[\\/]/.test(value) || /^\\\\[^\\]/.test(value);
}

/**
 * A client-supplied filesystem path (L03 §5.12): absolute, NFC, no NUL, ≤ 4 096 UTF-8 bytes. The
 * client normalises to NFC before sending (macOS pickers may return NFD).
 */
export const AbsolutePathSchema = z
  .string()
  .min(1)
  .max(PATH_MAX_BYTES)
  .refine((p) => !p.includes('\0'), 'path contains NUL')
  .refine(isAbsolutePath, 'path is not absolute')
  .refine((p) => p === p.normalize('NFC'), 'path is not NFC')
  .refine((p) => utf8Length(p) <= PATH_MAX_BYTES, 'path too long');

/** `folders.list` item (L03 §3). */
export const TrustedFolderSchema = z.object({
  /** Realpath, NFC, no trailing separator. */
  path: AbsolutePathSchema,
  grantedAt: IsoTime,
});
export type TrustedFolder = z.infer<typeof TrustedFolderSchema>;

// ---------------------------------------------------------------------------------------------
// Audit (L03 §5.12; `events` rows with `audit = 1`, L02 §2.2)

/**
 * One audit record. `payload` is the stored, redacted event payload (ids, kinds, labels, message
 * keys; never a secret value, L03 §3.2); its shape is the event's catalogue entry (events.ts).
 */
export const AuditRowSchema = z.object({
  id: idSchema('evt'),
  seq: z.number().int().min(1),
  /** `<entity>.<past-tense>`; any module's audit event, so not narrowed to L03's. */
  name: z.string().min(1).max(64),
  at: IsoTime,
  principal: PrincipalSchema,
  entityKind: z.string().max(32).nullable(),
  entityId: z.string().max(128).nullable(),
  /** null = this Core; `host:<hst_id>` for events mirrored from a host. */
  origin: z.string().max(80).nullable(),
  payload: z.record(z.string().max(64), z.unknown()),
});
export type AuditRow = z.infer<typeof AuditRowSchema>;
