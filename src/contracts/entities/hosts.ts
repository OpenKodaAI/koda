import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import { ErrorCodeSchema, MessageRefSchema } from '../schemas/error';
import * as views from '../views/hosts';
import { AgentIdSchema } from './agent-parts';
import { AutomationIdSchema, HostIdSchema } from './automation-runs';
import { HostCapabilitiesSchema, HostMetricsSchema, HostSandboxSchema } from './host-capabilities';
import { base64Url } from './remote';
import { SecretRefSchema, SecureFormIdSchema } from './vault';

/** Remote hosts (L24b §2.1, §3.1, §5.23, §5.33). */

const IsoTime = z.iso.datetime();
const Count = z.int().min(0);
const Port = z.int().min(1).max(65_535);
const noControl = (value: string) => !/[\0\r\n]/.test(value);
/** Text that reaches an argument of `ssh`: no control character and no leading dash. */
const argument = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => noControl(value) && !value.startsWith('-'));
const RemotePath = z.string().min(1).max(4_096).refine(noControl);
export const HostNameSchema = z.string().trim().min(1).max(40).refine(noControl);
export const HostAddressSchema = argument(253).refine((value) => !/[\s/@]/.test(value));
/** `SHA256:` and 43 characters of base64 without padding, as OpenSSH prints it. */
export const HostKeyFingerprintSchema = z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}$/);
export const ForwardIdSchema = idSchema('pfw');
export const HostGrantIdSchema = idSchema('ihg');
export const InstallIdSchema = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);

export const HOST_LIMITS = {
  jumpDepth: 3,
  envEntries: 50,
  concurrencyMax: 16,
  forwards: 32,
  maxOfflineDays: 365,
  orphanDays: 3_650,
} as const;

const EnvKey = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,254}$/);
const HostEnvSchema = z
  .array(
    z.union([
      z.strictObject({ key: EnvKey, value: z.string().max(32_768) }),
      /** One that this host already has. */
      z.strictObject({ key: EnvKey, secretRef: SecretRefSchema }),
      /**
       * The field `env_<key>` of the form of the same call, else the secret that is stored under
       * this name. The interface never has its reference.
       */
      z.strictObject({ key: EnvKey, secret: z.literal(true) }),
    ]),
  )
  .max(HOST_LIMITS.envEntries);

const input = {
  name: HostNameSchema,
  /** Absent when `sshConfigAlias` names the entry that has it. */
  address: HostAddressSchema.nullable().optional(),
  port: Port.optional(),
  username: argument(256)
    .refine((value) => !/\s/.test(value))
    .nullable()
    .optional(),
  auth: z.enum(views.HOST_AUTH_KINDS).optional(),
  keyPath: RemotePath.nullable().optional(),
  /**
   * Fields `passphrase` or `password`, and `env_<key>` for each new secret of `env`, typed in a
   * secure form with the target `host`. No value travels here (R14).
   */
  secretFormId: SecureFormIdSchema.optional(),
  jumpHostId: HostIdSchema.nullable().optional(),
  transport: z.enum(views.HOST_TRANSPORTS).optional(),
  sshConfigAlias: argument(256).nullable().optional(),
  defaultDir: RemotePath.nullable().optional(),
  concurrency: z.int().min(1).max(HOST_LIMITS.concurrencyMax).optional(),
  env: HostEnvSchema.optional(),
  mode: z.enum(views.HOST_MODES).optional(),
  agentForwarding: z.boolean().optional(),
  keepConnected: z.boolean().optional(),
};
export const HostInputSchema = z
  .strictObject(input)
  .refine((host) => Boolean(host.address) || Boolean(host.sshConfigAlias), { path: ['address'] });
export const HostPatchSchema = z.strictObject(input).partial();

export const HostViewSchema = z.strictObject({
  id: HostIdSchema,
  name: z.string().max(200),
  kind: z.enum(['local', 'ssh']),
  address: z.string().max(2_048).optional(),
  status: z.enum(['online', 'offline', 'connecting']),
  mode: z.enum(views.HOST_MODES).optional(),
  linkState: z.enum(views.HOST_LINK_STATES).optional(),
  via: HostIdSchema.optional(),
  lastSeenAt: IsoTime.optional(),
  error: z.strictObject({ key: z.string().min(1).max(200) }).optional(),
  metrics: HostMetricsSchema.optional(),
  coreVersion: z.string().max(128).optional(),
  coreState: z.enum(views.HOST_CORE_STATES).optional(),
  activeRuns: Count.optional(),
  sandbox: HostSandboxSchema.optional(),
  cleanupPending: z.boolean().optional(),
  /** The kill switch of the host itself is on. Absent while it is not known to be. */
  killSwitchOn: z.boolean().optional(),
  platform: z.enum(['posix', 'windows']).optional(),
  autonomy: z
    .strictObject({
      enabled: z.boolean(),
      bootService: z.enum(views.BOOT_SERVICE_STATES),
      installs: Count,
    })
    .optional(),
  hidden: z.boolean().optional(),
  archivedAt: IsoTime.optional(),
});

export const HostDetailViewSchema = HostViewSchema.extend({
  port: Port,
  username: z.string().max(256).optional(),
  auth: z.enum(views.HOST_AUTH_KINDS),
  keyPath: z.string().max(4_096).optional(),
  secretStored: z.boolean(),
  jumpHostId: HostIdSchema.optional(),
  jumpHostIds: z.array(HostIdSchema).min(1).max(HOST_LIMITS.jumpDepth).optional(),
  transport: z.enum(views.HOST_TRANSPORTS),
  sshConfigAlias: z.string().max(256).optional(),
  proxyCommand: z
    .strictObject({
      command: z.string().max(8_192),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
      confirmed: z.boolean(),
    })
    .optional(),
  hostKey: z
    .strictObject({
      alg: z.string().max(128),
      sha256: HostKeyFingerprintSchema,
      confirmedAt: IsoTime.optional(),
    })
    .optional(),
  shownKey: z
    .strictObject({ alg: z.string().max(128), sha256: HostKeyFingerprintSchema })
    .optional(),
  keyCheck: z
    .strictObject({
      verdict: z.enum(views.HOST_KEY_VERDICTS),
      against: z
        .strictObject({
          alg: z.string().max(128),
          sha256: HostKeyFingerprintSchema,
          from: z.enum(views.HOST_KEY_SOURCES),
          file: z.string().max(4_096).optional(),
          line: z.int().positive().optional(),
        })
        .optional(),
    })
    .optional(),
  prompt: z
    .strictObject({
      formId: SecureFormIdSchema,
      hostId: HostIdSchema,
      instructions: z.string().max(2_048),
      fields: z
        .array(
          z.strictObject({
            name: z.string().min(1).max(64),
            label: z.string().max(512),
            echo: z.boolean(),
          }),
        )
        .min(1)
        .max(8),
      expiresAt: IsoTime,
    })
    .optional(),
  defaultDir: z.string().max(4_096).optional(),
  concurrency: z.int().min(1).max(HOST_LIMITS.concurrencyMax),
  /** A secret entry has no value, only the mark. */
  env: z
    .array(
      z.strictObject({
        key: EnvKey,
        value: z.string().max(32_768).optional(),
        secret: z.boolean().optional(),
      }),
    )
    .max(HOST_LIMITS.envEntries),
  agentForwarding: z.boolean(),
  keepConnected: z.boolean(),
  capabilities: HostCapabilitiesSchema.optional(),
  managedRuntimes: z
    .array(
      z.strictObject({
        kind: z.enum(views.MANAGED_RUNTIMES),
        version: z.string().max(128),
        consentedAt: IsoTime,
      }),
    )
    .max(views.MANAGED_RUNTIMES.length),
  /** What `hosts.installRuntime` would bring there. Empty where no build of a runtime runs. */
  offeredRuntimes: z
    .array(
      z.strictObject({
        kind: z.enum(views.MANAGED_RUNTIMES),
        version: z.string().min(1).max(128),
        url: z.url({ protocol: /^https$/ }),
        bytes: z.int().positive(),
        directory: z.string().min(1).max(1_024),
      }),
    )
    .max(views.MANAGED_RUNTIMES.length),
  webhookBase: z.string().max(2_048).optional(),
  maxOfflineDays: z.int().min(1).max(HOST_LIMITS.maxOfflineDays).nullable(),
  orphanDays: z.int().min(1).max(HOST_LIMITS.orphanDays).nullable(),
  envelopePct: z.int().min(1).max(100),
  devicePath: z.boolean(),
  createdAt: IsoTime,
  updatedAt: IsoTime,
});

/** One `Host` entry of `~/.ssh/config`. What Koda cannot follow is named, never dropped. */
export const SshConfigAliasSchema = z.strictObject({
  alias: z.string().min(1).max(256),
  hostName: z.string().max(253),
  user: z.string().max(256).optional(),
  port: Port.optional(),
  proxyJump: z.string().max(1_024).optional(),
  proxyCommand: z.string().max(8_192).optional(),
  unsupported: z.array(z.string().max(128)).max(64),
});

export const HostTestResultSchema = z.strictObject({
  steps: z
    .array(
      z.strictObject({
        id: z.enum(views.HOST_TEST_STEPS),
        ok: z.boolean(),
        ms: Count,
        errorCode: ErrorCodeSchema.optional(),
        detail: MessageRefSchema.strict().optional(),
      }),
    )
    .max(views.HOST_TEST_STEPS.length * HOST_LIMITS.jumpDepth),
  hostKey: z
    .strictObject({
      alg: z.string().max(128),
      sha256: HostKeyFingerprintSchema,
      known: z.enum(['match', 'unknown', 'mismatch']),
      /** The jump host that showed it. Absent for the host that was tested. */
      via: HostIdSchema.optional(),
    })
    .optional(),
});

/** Loopback names are the only targets a device opens without a yes here (L24b §5.9). */
export const FORWARD_LOOPBACK = ['127.0.0.1', '::1', 'localhost'] as const;
export const ForwardViewSchema = z.strictObject({
  id: ForwardIdSchema,
  hostId: HostIdSchema,
  remoteHost: z.string().max(253),
  remotePort: Port,
  localPort: Port,
  localUrl: z.string().max(256),
  label: z.string().max(200).optional(),
  state: z.enum(['open', 'closed', 'error']),
  createdAt: IsoTime,
});

/** The list can be long and is saved as text by the user. It holds references, never a value. */
export const HostOwedViewSchema = z.strictObject({
  hostId: HostIdSchema,
  name: z.string().max(200),
  reachable: z.boolean(),
  lastSeenAt: IsoTime.nullable(),
  lastSyncAt: IsoTime.nullable(),
  uninstalls: z
    .array(
      z.strictObject({
        automationId: AutomationIdSchema,
        name: z.string().max(200),
        since: IsoTime.optional(),
      }),
    )
    .max(1_000),
  vaultRefs: z
    .array(
      z.strictObject({
        ref: z.string().max(256),
        kind: z.string().max(64),
        vendor: z.string().max(200).optional(),
        rotateUrl: z.string().max(2_048).optional(),
      }),
    )
    .max(1_000),
  oauthGrants: z
    .array(
      z.strictObject({
        grantId: HostGrantIdSchema,
        vendor: z.string().max(200),
        accountLabel: z.string().max(200),
        status: z.enum(['push_owed', 'active', 'needs_reauthorize', 'revoke_owed']),
        revocable: z.enum(['endpoint', 'manual']),
        manualUrl: z.string().max(2_048).optional(),
      }),
    )
    .max(1_000),
  cleanupPending: z.boolean(),
  cleanupError: z
    .strictObject({
      code: ErrorCodeSchema,
      step: z.enum(views.HOST_CLEANUP_STEPS).optional(),
      reason: z
        .string()
        .regex(/^[a-z_\d]{1,40}$/)
        .optional(),
    })
    .optional(),
  adminUndo: z.string().max(2_048).optional(),
  stopsOwed: Count,
  pausesOwed: Count,
  controlsOwed: Count,
});

const Micro = z.int().min(0);
export const HostAutonomyStatusSchema = z.strictObject({
  enabled: z.boolean(),
  bootService: z.enum(views.BOOT_SERVICE_STATES),
  /**
   * What the boot service writes there, byte for byte. Absent while nobody knows the folders of the
   * host, and always for a paired device: it holds the home folder and the PATH of a computer.
   */
  boot: z
    .strictObject({
      files: z
        .array(z.strictObject({ path: z.string().max(1_024), text: z.string().max(16_384) }))
        .max(3),
      commands: z.array(z.string().max(2_048)).max(4),
      /** Null: the host did not say yet. */
      startsAt: z.enum(['boot', 'login']).nullable(),
      adminCommand: z.string().max(2_048).nullable(),
      /** The step at which the last try failed (`host.boot_service_failed`). */
      failedStep: z.string().max(64).nullable(),
    })
    .optional(),
  installs: z
    .array(
      z.strictObject({
        installId: InstallIdSchema,
        automationId: AutomationIdSchema,
        /** As the host got it. A routine has a row here too, and it is not in `automations.list`. */
        name: z.string().max(200),
        state: z.enum(views.HOST_INSTALL_STATES),
        desired: z.enum(['installed', 'paused', 'removed']),
        desiredReason: z.string().max(64).optional(),
        revWanted: z.int().min(1),
        revInstalled: z.int().min(1).nullable(),
        observed: z
          .strictObject({
            state: z.string().max(64),
            pausedReason: z.string().max(64).optional(),
            nextRunAt: IsoTime.optional(),
            at: IsoTime,
          })
          .optional(),
        uninstallOwed: z.boolean(),
        leaseUntil: IsoTime.nullable(),
      }),
    )
    .max(1_000),
  vaultRefs: Count,
  envelope: z
    .strictObject({
      workspaceMonthMicroUsd: Micro.nullable(),
      agentDay: z.array(z.strictObject({ agentId: AgentIdSchema, microUsd: Micro })).max(1_000),
      exhausted: z.boolean(),
    })
    .nullable(),
  /** What the other hosts leave of the budgets, in percent (L24b §5.33.7). */
  shareLeftPct: z.int().min(0).max(100).optional(),
  lastSyncAt: IsoTime.nullable(),
  quiesced: z.boolean(),
  room: z.strictObject({ id: base64Url(32), attached: z.boolean() }).nullable(),
});

/** `hosts.job`. The last item has `done`, with the error when it failed. */
export const HostJobProgressSchema = z.strictObject({
  step: z.string().min(1).max(64),
  pct: z.number().min(0).max(100).nullable(),
  done: z.boolean(),
  error: z
    .strictObject({ code: ErrorCodeSchema, params: MessageRefSchema.shape.params })
    .optional(),
});

/** L24b §5.33.1. A newer statement asks again. */
export const AUTONOMY_ACK_VERSION = 1;
export const ORPHAN_ACK_VERSION = 1;

export type HostInput = z.infer<typeof HostInputSchema>;
export type HostPatch = z.infer<typeof HostPatchSchema>;
export type HostTestResult = z.infer<typeof HostTestResultSchema>;
export type HostJobProgress = z.infer<typeof HostJobProgressSchema>;
export type SshConfigAlias = z.infer<typeof SshConfigAliasSchema>;
