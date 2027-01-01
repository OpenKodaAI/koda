import { M6_EVENT_CATALOGUE } from './events-m6';
import { M7_EVENT_CATALOGUE } from './events-m7';
import { M8_EVENT_CATALOGUE } from './events-m8';
import { M9_EVENT_CATALOGUE } from './events-m9';
import { M10_EVENT_CATALOGUE } from './events-m10';
import { M11_EVENT_CATALOGUE } from './events-m11';
import { M5_EVENT_CATALOGUE } from './events-m5';
import * as z from 'zod';
import { M4_EVENT_CATALOGUE } from './events-m4';
import { M3_EVENT_CATALOGUE } from './events-m3';
import { isRemotePrincipal, type Principal } from './principal';
import { ErrorCodeSchema } from './schemas/error';
import { idSchema } from './schemas/id-schema';
import { PrincipalSchema } from './schemas/principal';
import { WIPE_RESULTS_MAX, WipeStepResultSchema } from './entities/storage';

/**
 * Domain events of the M1 and M2 producers (L18 §2.6 is the single catalogue; L00 §4.6). Names are
 * `<entity>.<past-tense>`; `events.emit` refuses a name that is not here. `stored: true` events
 * are written to `events` (durable consumers may read them); `stored: false` ones only go on the
 * in-process bus after commit. Payloads hold ids, enums, numbers and message keys, never prose and
 * never secret values (L00 §4.5, L03); the serialised payload is ≤ 16 KiB (L02 §2.2). Zod-backed:
 * Core and tests only. M3 rows live in `events-m3.ts`; later milestones add their producers' rows.
 */

/** Payload version written to `events.v` for every row of this catalogue. */
export const EVENT_PAYLOAD_VERSION = 1;
export const EVENT_PAYLOAD_MAX_BYTES = 16_384;

export { idSchema };

const IsoTime = z.iso.datetime();
const Count = z.number().int().min(0);
const Bytes = z.number().int().min(0);
const MessageKey = z.string().min(1).max(200);
const Label = z.string().max(200);
const AgentId = idSchema('agt');
const ConversationId = idSchema('cnv');

const ProviderId = idSchema('prv');
const CredentialId = idSchema('crd');
/** A model id `<prv_id>:<slug>` (L04 §2.3); events carry ids, never URLs or bodies. */
const ModelRef = z.string().min(1).max(256);

const AgentPayload = z.strictObject({ agentId: AgentId });
const At = z.strictObject({ at: IsoTime });
const ConversationKind = z.enum(['dm', 'channel', 'session']);
const ConversationPayload = z.strictObject({
  conversationId: ConversationId,
  kind: ConversationKind,
});
const BackupKind = z.enum([
  'pre-migrate',
  'pre-update',
  'daily',
  'manual',
  'pre-restore',
  'pre-import',
  'rolled-back',
]);
const ClientPayload = z.strictObject({
  clientId: z.string().min(1).max(64),
  principal: PrincipalSchema,
  /** The channel the client came in on (L01 §3.1). */
  kind: z.enum(['desktop', 'remote', 'host-link', 'dev-attach', 'bridge']),
});

/** Metadata of a secret: ids, kinds, labels and owners, never values (L03 §3.2). */
const SecretPayload = z.strictObject({
  secretId: idSchema('sec'),
  kind: z.string().min(1).max(32),
  label: Label,
  ownerKind: z.string().max(32).nullable(),
  ownerId: z.string().max(128).nullable(),
});
const SecureFormPayload = z.strictObject({
  formId: idSchema('sfm'),
  origin: z.enum(['ui', 'agent']),
  purposeKey: MessageKey,
});
const VaultMethod = z.enum(['safe-storage', 'passphrase']);
const FolderPath = z.string().min(1).max(4_096);

interface EventSpec {
  /** The L-doc section that defines the payload. */
  producer: string;
  stored: boolean | 'agent-author';
  /** `remote-principal`: audit only when the event's principal is remote (L01 §3.5). */
  audit: boolean | 'remote-principal';
  payload: z.ZodType;
}

export const EVENT_CATALOGUE = {
  // L01 §3.5
  'core.started': {
    producer: 'L01 §3.5',
    stored: true,
    audit: false,
    payload: z.strictObject({
      coreVersion: z.string().max(64),
      bootMs: z.number().min(0),
      safeMode: z.boolean(),
      /** `kernel_meta` `boot.lastShutdown` before this boot; `none` on a new data directory. */
      previousShutdown: z.enum(['clean', 'running', 'none']),
    }),
  },
  'core.recovered_from_crash': {
    producer: 'L01 §3.5',
    stored: true,
    audit: false,
    payload: z.strictObject({
      lastCrashAt: IsoTime.nullable(),
      previousBootStable: z.boolean(),
    }),
  },
  'core.safe_mode_entered': {
    producer: 'L01 §3.5',
    stored: true,
    audit: true,
    payload: z.strictObject({ reason: z.enum(['crash-loop', 'user']) }),
  },
  'core.stopping': {
    producer: 'L01 §3.5',
    stored: true,
    audit: false,
    payload: z.strictObject({
      /** `prepareShutdown` reasons, a signal (headless), main gone, or an in-process close. */
      reason: z.enum([
        'quit',
        'update',
        'restart',
        'os-shutdown',
        'signal',
        'parent-closed',
        'close',
      ]),
    }),
  },
  'client.connected': {
    producer: 'L01 §3.5',
    stored: true,
    audit: 'remote-principal',
    payload: ClientPayload,
  },
  'client.disconnected': {
    producer: 'L01 §3.5',
    stored: true,
    audit: 'remote-principal',
    payload: ClientPayload,
  },
  'power.suspended': { producer: 'L01 §3.5', stored: false, audit: false, payload: At },
  'power.resumed': { producer: 'L01 §3.5', stored: false, audit: false, payload: At },
  'screen.locked': { producer: 'L01 §3.5', stored: false, audit: false, payload: At },
  'screen.unlocked': { producer: 'L01 §3.5', stored: false, audit: false, payload: At },
  'network.changed': {
    producer: 'L01 §3.5',
    stored: false,
    audit: false,
    payload: z.strictObject({ online: z.boolean() }),
  },

  // L02 §3 (storage)
  'storage.migrated': {
    producer: 'L02 §3',
    stored: true,
    audit: false,
    payload: z.strictObject({
      from: z.string().max(128).nullable(),
      to: z.string().max(128),
      ms: z.number().min(0),
    }),
  },
  'storage.backup_created': {
    producer: 'L02 §3',
    stored: true,
    audit: false,
    payload: z.strictObject({ kind: BackupKind, bytes: Bytes }),
  },
  'storage.backup_failed': {
    producer: 'L02 §3',
    stored: true,
    audit: false,
    payload: z.strictObject({ code: ErrorCodeSchema }),
  },
  'storage.integrity_failed': {
    producer: 'L02 §3',
    stored: true,
    audit: false,
    payload: z.strictObject({ check: z.string().min(1).max(64), detailKey: MessageKey }),
  },
  'storage.disk_low': {
    producer: 'L02 §3',
    stored: true,
    audit: false,
    payload: z.strictObject({ freeBytes: Bytes }),
  },
  'storage.disk_recovered': {
    producer: 'L02 §3',
    stored: true,
    audit: false,
    payload: z.strictObject({ freeBytes: Bytes }),
  },
  'storage.exported': {
    producer: 'L02 §3',
    stored: true,
    audit: true,
    payload: z.strictObject({ bytes: Bytes, includeWorkspaceFiles: z.boolean() }),
  },
  'storage.imported': {
    producer: 'L02 §3',
    stored: true,
    audit: true,
    payload: z.strictObject({ disabledCount: Count }),
  },
  'storage.restored': {
    producer: 'L02 §3',
    stored: true,
    audit: true,
    payload: z.strictObject({ resetCount: Count, devicesRevoked: Count }),
  },
  'storage.backup_deleted': {
    producer: 'L02 §3',
    stored: true,
    audit: true,
    payload: z.strictObject({ id: z.string().min(1).max(128), kind: BackupKind }),
  },
  'storage.wiped': {
    producer: 'L02 §3',
    stored: true,
    audit: true,
    payload: z.strictObject({
      results: z.array(WipeStepResultSchema.strict()).max(WIPE_RESULTS_MAX),
    }),
  },

  // L03 §3.2 (all audit)
  'secret.created': { producer: 'L03 §3.2', stored: true, audit: true, payload: SecretPayload },
  'secret.updated': {
    producer: 'L03 §3.2',
    stored: true,
    audit: true,
    /** Present when the switch "Allow on hosts" changed: what it is now (L03 §5.3). */
    payload: SecretPayload.extend({ allowOnHosts: z.boolean().optional() }),
  },
  'secret.deleted': { producer: 'L03 §3.2', stored: true, audit: true, payload: SecretPayload },
  'secret.revealed': { producer: 'L03 §3.2', stored: true, audit: true, payload: SecretPayload },
  'secret.copied': { producer: 'L03 §3.2', stored: true, audit: true, payload: SecretPayload },
  'secret.origin_mismatch': {
    producer: 'L03 §3.2',
    stored: true,
    audit: true,
    payload: SecretPayload.extend({
      targetOrigin: z.string().max(512),
      allowedOrigins: z.array(z.string().max(512)).max(32),
    }),
  },
  'vault.setup': {
    producer: 'L03 §3.2',
    stored: true,
    audit: true,
    /** `rewrapped`: an unlocked vault's current key re-wrapped (change passphrase, switch method). */
    payload: z.strictObject({ method: VaultMethod, rewrapped: z.boolean() }),
  },
  'vault.unlocked': {
    producer: 'L03 §3.2',
    stored: true,
    audit: true,
    payload: z.strictObject({ via: z.enum(['boot', 'passphrase', 'recovery', 'keychain-retry']) }),
  },
  'vault.unlock_failed': {
    producer: 'L03 §3.2',
    stored: true,
    audit: true,
    payload: z.strictObject({
      via: z.enum(['boot', 'passphrase', 'recovery', 'keychain-retry']),
      /** Consecutive failures (`kernel_meta` `vault.unlockAttempts`). */
      failures: Count,
    }),
  },
  'vault.recovery_changed': {
    producer: 'L03 §3.2',
    stored: true,
    audit: true,
    payload: z.strictObject({ set: z.boolean() }),
  },
  'vault.rekeyed': {
    producer: 'L03 §3.2',
    stored: true,
    audit: true,
    payload: z.strictObject({ keyId: idSchema('vk'), rewrapped: Count }),
  },
  'vault.reset': {
    producer: 'L03 §3.2',
    stored: true,
    audit: true,
    payload: z.strictObject({ keyId: idSchema('vk'), orphaned: Count }),
  },
  'media.host_added': {
    producer: 'L03 §3.2',
    stored: true,
    audit: true,
    payload: z.strictObject({ host: z.string().min(1).max(253) }),
  },
  'media.host_removed': {
    producer: 'L03 §3.2',
    stored: true,
    audit: true,
    payload: z.strictObject({ host: z.string().min(1).max(253) }),
  },
  'folder.trusted': {
    producer: 'L03 §3.2',
    stored: true,
    audit: true,
    payload: z.strictObject({
      path: FolderPath,
      configFiles: z.array(z.string().max(4_096)).max(64),
    }),
  },
  'folder.untrusted': {
    producer: 'L03 §3.2',
    stored: true,
    audit: true,
    payload: z.strictObject({ path: FolderPath }),
  },
  'secure_form.requested': {
    producer: 'L03 §3.2',
    stored: true,
    audit: true,
    payload: SecureFormPayload,
  },
  'secure_form.submitted': {
    producer: 'L03 §3.2',
    stored: true,
    audit: true,
    payload: SecureFormPayload,
  },
  'secure_form.cancelled': {
    producer: 'L03 §3.2',
    stored: true,
    audit: true,
    payload: SecureFormPayload,
  },

  // L06 §3.4 (conversations)
  'conversation.created': {
    producer: 'L06 §3.4',
    stored: true,
    audit: false,
    payload: ConversationPayload,
  },
  'conversation.archived': {
    producer: 'L06 §3.4',
    stored: true,
    audit: false,
    payload: ConversationPayload,
  },
  'conversation.deleted': {
    producer: 'L06 §3.4',
    stored: true,
    audit: false,
    payload: ConversationPayload,
  },
  'conversation.updated': {
    producer: 'L06 §3.4',
    stored: false,
    audit: false,
    payload: ConversationPayload.extend({
      changed: z
        .array(z.enum(['title', 'model', 'mode', 'autoCompact', 'archived']))
        .min(1)
        .max(5),
    }),
  },

  // L10 §3.4
  'agent.created': { producer: 'L10 §3.4', stored: true, audit: false, payload: AgentPayload },
  'agent.updated': {
    producer: 'L10 §3.4',
    stored: true,
    audit: false,
    /** The `AgentPatch` field names that changed. */
    payload: AgentPayload.extend({ fields: z.array(z.string().min(1).max(64)).max(64) }),
  },
  'agent.deleted': { producer: 'L10 §3.4', stored: true, audit: false, payload: AgentPayload },
  'agent.paused': { producer: 'L10 §3.4', stored: true, audit: false, payload: AgentPayload },
  'agent.resumed': { producer: 'L10 §3.4', stored: true, audit: false, payload: AgentPayload },
  'agent.archived': { producer: 'L10 §3.4', stored: true, audit: false, payload: AgentPayload },
  'agent.unarchived': { producer: 'L10 §3.4', stored: true, audit: false, payload: AgentPayload },
  'agent.instructions_changed': {
    producer: 'L10 §3.4',
    stored: true,
    audit: false,
    payload: AgentPayload.extend({
      version: z.number().int().min(1),
      author: z.enum(['user', 'import', 'template']),
    }),
  },

  // L04 §3 (M2). Persisted rows are in the L18 §2.6 catalogue; the rest are bus-only.
  'provider.credential_failed': {
    producer: 'L04 §3',
    stored: true,
    audit: false,
    payload: z.strictObject({
      providerId: ProviderId,
      credentialId: CredentialId,
      code: ErrorCodeSchema,
    }),
  },
  'provider.defaults_changed': {
    producer: 'L04 §3, §5.8',
    stored: true,
    audit: false,
    payload: z.strictObject({
      role: z.enum(['chat', 'coding', 'fast', 'title']),
      /** null when the role was unset (first connect, breakdown §6 Q2). */
      fromModelId: ModelRef.nullable(),
      /** null when a `fast` or `title` default was cleared (§5.8). */
      toModelId: ModelRef.nullable(),
    }),
  },
  'usage.limit_reached': {
    producer: 'L04 §3, §5.11',
    stored: true,
    audit: false,
    payload: z.strictObject({
      providerId: ProviderId,
      credentialId: CredentialId,
      windowKey: z.string().min(1).max(32).optional(),
      resetsAt: IsoTime.optional(),
    }),
  },
  'provider.connected': {
    producer: 'L04 §3',
    stored: false,
    audit: false,
    payload: z.strictObject({ providerId: ProviderId }),
  },
  'provider.disconnected': {
    producer: 'L04 §3',
    stored: false,
    audit: false,
    payload: z.strictObject({ providerId: ProviderId }),
  },
  'provider.models_synced': {
    producer: 'L04 §3, §5.4',
    stored: false,
    audit: false,
    payload: z.strictObject({
      providerId: ProviderId,
      added: Count,
      removed: Count,
      updated: Count,
    }),
  },
  'catalogue.refreshed': {
    producer: 'L04 §3, §5.3',
    stored: false,
    audit: false,
    payload: z.strictObject({
      source: z.enum(['bundled', 'remote']),
      changedModels: Count,
      newPriceVersions: Count,
    }),
  },
  'price_rule.added': {
    producer: 'L04 §3, §2.5',
    stored: false,
    audit: false,
    payload: z.strictObject({ priceRuleId: idSchema('prr'), version: z.number().int().min(1) }),
  },
  'usage_window.updated': {
    producer: 'L04 §3, §5.11',
    stored: false,
    audit: false,
    payload: z.strictObject({
      credentialId: CredentialId,
      windowKey: z.string().min(1).max(32),
      /** 0–1; null = the report carried no value (unknown stays unknown). */
      used: z.number().min(0).max(1).nullable(),
      resetsAt: IsoTime.nullable(),
    }),
  },
  'usage_window.reset': {
    producer: 'L04 §3, §4.3',
    stored: false,
    audit: false,
    payload: z.strictObject({
      credentialId: CredentialId,
      windowKey: z.string().min(1).max(32),
      peakUsed: z.number().min(0).max(1).nullable(),
    }),
  },

  // L21 §3 (M2: the write side)
  'usage.recorded': {
    producer: 'L21 §3',
    stored: false,
    audit: false,
    payload: z.strictObject({
      usageEventId: idSchema('use'),
      runId: z.string().max(64).optional(),
      rootRunId: z.string().max(64).optional(),
      agentId: AgentId.optional(),
      /** micro-USD; null when an `api` row is unpriced (L21 §2.1 generated columns). */
      billedMicro: z.number().int().min(0).nullable(),
      equivalentMicro: z.number().int().min(0).nullable(),
    }),
  },

  // L25 §3.4 (inbox shell: no item producers until M7)
  'inbox.item_created': {
    producer: 'L25 §3.4',
    stored: false,
    audit: false,
    payload: z.strictObject({ itemId: idSchema('inb'), kind: z.string().min(1).max(64) }),
  },
  'inbox.changed': {
    producer: 'L25 §3.4',
    stored: false,
    audit: false,
    payload: z.strictObject({ unread: Count }),
  },

  // L26 §3
  'settings.changed': {
    producer: 'L26 §3',
    stored: false,
    audit: false,
    payload: z.strictObject({
      key: z.string().min(1).max(128),
      scope: z.enum(['workspace', 'device']),
      principal: PrincipalSchema,
    }),
  },
  'profile.changed': {
    producer: 'L26 §3',
    stored: false,
    audit: false,
    payload: z.strictObject({}),
  },
  'onboarding.completed': {
    producer: 'L26 §3',
    stored: false,
    audit: false,
    payload: z.strictObject({ skipped: z.boolean() }),
  },

  // M3 producers: L03 row MAC, L06, L07, L08, L09, L25 (events-m3.ts)
  ...M3_EVENT_CATALOGUE,
  ...M4_EVENT_CATALOGUE,
  ...M5_EVENT_CATALOGUE,
  ...M6_EVENT_CATALOGUE,
  ...M7_EVENT_CATALOGUE,
  ...M8_EVENT_CATALOGUE,
  ...M9_EVENT_CATALOGUE,
  ...M10_EVENT_CATALOGUE,
  ...M11_EVENT_CATALOGUE,
} as const satisfies Record<string, EventSpec>;

export type EventName = keyof typeof EVENT_CATALOGUE;
export type EventPayload<N extends EventName> = z.infer<(typeof EVENT_CATALOGUE)[N]['payload']>;

export const EVENT_NAMES = Object.keys(EVENT_CATALOGUE) as EventName[];

export function isEventName(name: string): name is EventName {
  return Object.hasOwn(EVENT_CATALOGUE, name);
}

/** Validates a payload for `name`; producers call it before `events.emit` writes or publishes. */
export function parseEventPayload<N extends EventName>(
  name: N,
  payload: unknown,
): z.ZodSafeParseResult<EventPayload<N>> {
  const schema: z.ZodType = EVENT_CATALOGUE[name].payload;
  // The catalogue entry for `name` is the schema whose output is `EventPayload<N>`.
  return schema.safeParse(payload) as z.ZodSafeParseResult<EventPayload<N>>;
}

/** L18 §2.6 footnote 2. Call after payload validation. */
export function shouldStoreEvent<N extends EventName>(name: N, payload: EventPayload<N>): boolean {
  const { stored } = EVENT_CATALOGUE[name];
  return stored === 'agent-author' ? 'author' in payload && payload.author === 'agent' : stored;
}

/** Whether a row for `name` emitted by `principal` is written with `audit = 1`. */
export function isAuditEvent(name: EventName, principal: Principal): boolean {
  const { audit } = EVENT_CATALOGUE[name];
  return audit === 'remote-principal' ? isRemotePrincipal(principal) : audit;
}
