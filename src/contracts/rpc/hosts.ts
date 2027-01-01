import { eventIterator, oc } from '@orpc/contract';
import * as z from 'zod';
import { AutomationIdSchema, HostIdSchema } from '../entities/automation-runs';
import { ConversationIdSchema } from '../entities/conversation';
import { HostCapabilitiesSchema, HostMetricsSchema } from '../entities/host-capabilities';
import {
  ForwardIdSchema,
  ForwardViewSchema,
  HOST_LIMITS,
  HostAddressSchema,
  HostAutonomyStatusSchema,
  HostDetailViewSchema,
  HostInputSchema,
  HostJobProgressSchema,
  HostKeyFingerprintSchema,
  HostOwedViewSchema,
  HostPatchSchema,
  HostTestResultSchema,
  HostViewSchema,
  SshConfigAliasSchema,
} from '../entities/hosts';
import { RepoSchema } from '../entities/code';
import { SessionIdSchema } from '../entities/session';
import { idSchema } from '../schemas/ids';
import { MANAGED_RUNTIMES } from '../views/hosts';
import { OkResultSchema, StreamIdSchema, commandInput, commandResult, streamFrame } from './common';

/** `hosts.*` and `code.cloneOnHost` (L24b §3.1). Metadata: `host-meta.ts`. */

const id = HostIdSchema;
const hostId = HostIdSchema;
const byId = z.strictObject({ id });
const host = commandResult(HostDetailViewSchema);
const jobId = z.string().min(1).max(64);
const job = commandResult(z.strictObject({ jobId }));
const path = z.string().min(1).max(4_096);
const Port = z.int().min(1).max(65_535);
/** The number of the item. Each one stands alone, so a client that fell behind asks no more. */
const Item = z.int().min(0);
const watch = { streamId: StreamIdSchema.optional() };

export const hostsContract = {
  /** Hosts, then this computer first. Jump hosts made from a file show only with `includeHidden`. */
  list: oc
    .input(
      z.strictObject({
        includeArchived: z.boolean().optional(),
        includeHidden: z.boolean().optional(),
      }),
    )
    .output(z.array(HostViewSchema).max(1_000)),
  /** Errors: `host.not_found`. */
  get: oc.input(byId).output(HostDetailViewSchema),
  /** Errors: `host.ssh_config_unreadable`. */
  sshConfigAliases: oc.input(z.strictObject({})).output(z.array(SshConfigAliasSchema).max(1_000)),
  /** Errors: `host.name_taken`, `host.invalid`, `host.jump_cycle`, `host.mode_unavailable`. */
  create: oc.input(commandInput({ host: HostInputSchema })).output(host),
  /** Errors: those of `create`, `host.not_found`, `host.busy`. */
  update: oc
    .input(commandInput({ id, patch: HostPatchSchema, resetNamespace: z.boolean().optional() }))
    .output(host),
  /** Keeps the connection secrets while the cleanup is pending. Errors: `host.not_found`, `host.in_use`. */
  archive: oc.input(commandInput({ id })).output(
    commandResult(
      z.strictObject({
        ok: z.literal(true),
        cleanup: z.enum(['done', 'pending']),
        owed: HostOwedViewSchema,
      }),
    ),
  ),
  /** Gives up the cleanup of a host nobody can reach. Errors: `host.not_found`, `host.abandon_unneeded`. */
  abandon: oc.input(commandInput({ id, confirm: z.literal(true) })).output(
    commandResult(
      z.strictObject({
        revoked: z
          .array(z.strictObject({ grantId: z.string().max(64), ok: z.boolean() }))
          .max(1_000),
        /** What the user must change at the vendor, because the host still has it. */
        manual: z
          .array(
            z.strictObject({
              ref: z.string().max(256),
              kind: z.string().max(64),
              rotateUrl: z.string().max(2_048).optional(),
            }),
          )
          .max(1_000),
      }),
    ),
  ),
  owed: oc
    .input(z.strictObject({ id: id.optional() }))
    .output(z.array(HostOwedViewSchema).max(1_000)),
  /** Errors: `host.deferred_not_found`, and on `apply` those of the owner of the write. */
  resolveDeferred: oc
    .input(
      commandInput({
        hostId,
        callId: z.string().min(1).max(64),
        action: z.enum(['apply', 'discard']),
      }),
    )
    .output(commandResult(z.strictObject({ outcome: z.enum(['applied', 'discarded']) }))),
  /** Errors: `host.not_found`, `host.busy`. */
  forget: oc.input(commandInput({ id })).output(
    commandResult(
      z.strictObject({
        removed: z.boolean(),
        unreachable: z.boolean(),
        owed: HostOwedViewSchema,
      }),
    ),
  ),
  /** A failure is a step, never an error. Errors: `host.not_found`. */
  test: oc
    .input(
      commandInput({
        target: z.union([byId, z.strictObject({ draft: HostInputSchema })]),
      }),
    )
    .output(commandResult(HostTestResultSchema)),
  /** Only the key the host showed last. Errors: `host.not_found`, `host.key_mismatch_unconfirmed`. */
  trustKey: oc.input(commandInput({ id, sha256: HostKeyFingerprintSchema })).output(host),
  /** Only the command shown for this host. Errors: `host.not_found`, `host.proxy_command_unconfirmed`. */
  confirmProxyCommand: oc
    .input(commandInput({ id, sha256: z.string().regex(/^[0-9a-f]{64}$/) }))
    .output(host),
  /** The way out of `failed` and `needs_user`. Errors: those of L24b §6. */
  connect: oc.input(commandInput({ id })).output(host),
  /** Errors: `host.not_found`. */
  disconnect: oc.input(commandInput({ id })).output(host),
  /**
   * `portableAckVersion`: the person accepted `host.portable_core_risk` (L24b §5.29). Errors:
   * `host.unsupported_platform`, `host.portable_ack_required`, `host.install_failed`, `host.offline`.
   */
  installCore: oc
    .input(commandInput({ id, portableAckVersion: z.int().min(1).optional() }))
    .output(job),
  /** `stopRuns` is "Stop runs and update now" (L24b §5.22). Errors: `host.busy`, those of `installCore`. */
  updateCore: oc
    .input(commandInput({ id, whenIdle: z.boolean(), stopRuns: z.boolean().optional() }))
    .output(job),
  /** Ends after the item with `done`. */
  job: oc
    .input(z.strictObject({ jobId, ...watch }))
    .output(eventIterator(streamFrame(HostJobProgressSchema, Item))),
  /** Errors: `host.not_found`, `host.offline`. */
  probe: oc.input(commandInput({ id })).output(commandResult(HostCapabilitiesSchema)),
  /** Errors: `host.not_found`, `host.offline`. */
  metrics: oc
    .input(z.strictObject({ id, ...watch }))
    .output(eventIterator(streamFrame(HostMetricsSchema, Item))),
  /** Folders only. Errors: `host.offline`, `host.path_denied`. */
  browse: oc.input(z.strictObject({ id, path })).output(
    z.strictObject({
      entries: z
        .array(z.strictObject({ name: z.string().max(1_024), kind: z.enum(['dir', 'link']) }))
        .max(5_000),
      truncated: z.boolean(),
    }),
  ),
  /** Errors: `host.offline`, `host.core_incompatible`. */
  reattachMirror: oc
    .input(commandInput({ conversationId: ConversationIdSchema }))
    .output(commandResult(z.strictObject({ sessionId: SessionIdSchema }))),
  /** Errors: `host.offline`, `host.install_failed`, `host.unsupported_platform`. */
  installRuntime: oc.input(commandInput({ id, kind: z.enum(MANAGED_RUNTIMES) })).output(job),
  /**
   * "Run on its own" (L24b §5.33). Errors: `host.autonomy_requires_core`,
   * `host.autonomy_ack_required`, `host.offline`, `host.boot_service_failed`.
   */
  setAutonomy: oc
    .input(
      commandInput({
        id,
        enabled: z.boolean(),
        ackVersion: z.int().min(1).optional(),
        bootService: z.boolean().optional(),
        webhookBase: z.string().max(2_048).startsWith('https://').nullable().optional(),
        /** Days of the lease. Null: until the user changes it. */
        maxOfflineDays: z.int().min(1).max(HOST_LIMITS.maxOfflineDays).nullable().optional(),
        /** Days. Null: never, which needs `orphanAckVersion`. */
        orphanDays: z.int().min(1).max(HOST_LIMITS.orphanDays).nullable().optional(),
        orphanAckVersion: z.int().min(1).optional(),
        /** What the host may spend by itself, in percent of each budget that applies (R5001). */
        envelopePct: z.int().min(1).max(100).optional(),
        /** Paired devices answer this host through a room of its own (R4482). */
        devicePath: z.boolean().optional(),
      }),
    )
    .output(host),
  /** Errors: `host.not_found`. */
  autonomyStatus: oc.input(byId).output(HostAutonomyStatusSchema),
  /** "Take over now" (L24b §4.8). Errors: `automation.not_installed`. */
  takeOverAutomation: oc
    .input(commandInput({ automationId: AutomationIdSchema, ack: z.literal(true) }))
    .output(OkResultSchema),
  forwards: {
    list: oc
      .input(z.strictObject({ hostId: hostId.optional() }))
      .output(z.array(ForwardViewSchema).max(1_000)),
    /**
     * Errors: `host.not_found`, `host.offline`, `host.forward_limit`,
     * `host.local_port_unavailable`, `host.invalid`.
     */
    open: oc
      .input(commandInput({ hostId, remotePort: Port, remoteHost: HostAddressSchema.optional() }))
      .output(commandResult(ForwardViewSchema)),
    close: oc.input(commandInput({ id: ForwardIdSchema })).output(OkResultSchema),
  },
};

/** `code.cloneOnHost`. Errors: `host.not_found`, `host.offline`, `git.clone_failed`, L20 §5.1. */
export const cloneOnHost = oc
  .input(
    commandInput({
      hostId,
      url: z.string().min(1).max(8_192),
      dir: path.optional(),
      gitProfileId: idSchema('gpr').optional(),
    }),
  )
  .output(commandResult(RepoSchema));
