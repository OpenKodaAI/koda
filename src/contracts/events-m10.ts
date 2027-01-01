import * as z from 'zod';
import { AutomationIdSchema } from './entities/automation-runs';
import { ForwardIdSchema } from './entities/hosts';
import { DeviceIdSchema, PairingIdSchema } from './entities/remote';
import { RunIdSchema, SessionIdSchema } from './entities/session';
import { producer } from './event-producer';
import { idSchema } from './schemas/ids';
import { ErrorCodeSchema } from './schemas/error';
import { PrincipalSchema } from './schemas/principal';
import { BOOT_SERVICE_STATES, HOST_INSTALL_STATES, MANAGED_RUNTIMES } from './views/hosts';

const remote = producer('L24 §3.2');
const host = producer('L24b §3.3');
const hostId = idSchema('hst');
const byHost = z.strictObject({ hostId });
const device = z.strictObject({ deviceId: DeviceIdSchema });
const label = z.string().min(1).max(128);
const Count = z.int().min(0);
/** Kept for a year and shown in the activity log (L02 §5.6). */
const audit = <T extends object>(event: T): Omit<T, 'audit'> & { audit: true } => ({
  ...event,
  audit: true,
});
/** No address of a person: a peer address or the number of a relay stream. */
const source = z.string().max(256).nullable();

export const M10_EVENT_CATALOGUE = {
  'remote.server_started': audit(
    remote(true, z.strictObject({ reach: label, port: z.int().min(1).max(65_535) })),
  ),
  'remote.server_stopped': audit(
    remote(
      true,
      z.strictObject({ reach: label, reason: z.enum(['disabled', 'error', 'rebind', 'shutdown']) }),
    ),
  ),
  'remote.pairing_started': audit(
    remote(
      true,
      z.strictObject({
        pairingId: PairingIdSchema,
        scopes: z.array(label).max(8),
        hostId: hostId.optional(),
      }),
    ),
  ),
  'remote.pairing_claimed': audit(
    remote(true, z.strictObject({ pairingId: PairingIdSchema, source })),
  ),
  'remote.device_paired': audit(
    remote(true, device.extend({ scopes: z.array(label).max(8), hostId: hostId.optional() })),
  ),
  'remote.device_renewed': audit(
    remote(true, device.extend({ expiresAt: z.iso.datetime().nullable() })),
  ),
  'remote.device_expired': audit(remote(true, device)),
  'remote.device_revoked': audit(
    remote(true, device.extend({ reason: z.enum(['user', 'self', 'restore']) })),
  ),
  'remote.handshake_failed': audit(
    remote(true, z.strictObject({ source, reason: z.string().min(1).max(64) })),
  ),
  'remote.connection_opened': audit(remote(true, device.extend({ connectionId: label, source }))),
  'remote.connection_closed': audit(
    remote(
      true,
      device.extend({ connectionId: label, reason: z.string().min(1).max(64), seconds: Count }),
    ),
  ),
  /** Not the words of the message: only that one left (L24 §5.10). */
  'remote.push_sent': audit(
    remote(true, device.extend({ itemId: z.string().max(64).nullable(), delivered: z.boolean() })),
  ),
  'remote.webauthn_registered': audit(
    remote(true, device.extend({ via: z.enum(['pairing', 'desktop']) })),
  ),
  'remote.webauthn_cleared': audit(remote(true, device)),

  'host.created': host(true, byHost),
  /** Edits of a host decide where work runs, so they are kept as the others below. */
  'host.updated': audit(host(true, byHost.extend({ changed: z.array(label).max(32) }))),
  'host.archived': host(true, byHost.extend({ cleanup: z.enum(['done', 'pending']) })),
  /** What a consumer reads for "came online" and "went offline". */
  'host.status_changed': host(
    true,
    byHost.extend({
      from: z.enum(['online', 'connecting', 'offline']),
      to: z.enum(['online', 'connecting', 'offline']),
    }),
  ),
  'host.connected': host(true, byHost),
  'host.disconnected': host(true, byHost.extend({ reason: z.string().min(1).max(64) })),
  'host.needs_user': host(
    true,
    byHost.extend({ reason: z.enum(['auth', 'secret', 'prompt', 'proxy-command']) }),
  ),
  'host.key_trusted': audit(host(true, byHost)),
  'host.key_mismatch': audit(host(true, byHost)),
  'host.core_installed': audit(host(true, byHost.extend({ version: label.optional() }))),
  'host.core_updated': audit(host(true, byHost.extend({ version: label.optional() }))),
  /** The whole command is in the session. Here only its program and the digest (L24b §7). */
  'host.exec': audit(
    host(
      true,
      byHost.extend({
        runId: RunIdSchema.optional(),
        principal: PrincipalSchema,
        argv0: z.string().max(4_096),
        argvSha256: z.string().regex(/^[0-9a-f]{64}$/),
        cwd: z.string().max(4_096),
        exitCode: z.int().nullable(),
        durationMs: Count,
      }),
    ),
  ),
  'host.home_denied': audit(
    host(
      true,
      byHost.extend({
        callId: z.string().max(64).optional(),
        service: label.optional(),
        reason: z.string().min(1).max(64),
      }),
    ),
  ),
  'host.forward_opened': host(
    true,
    byHost.extend({
      forwardId: ForwardIdSchema,
      remotePort: z.int().min(1).max(65_535),
      loopback: z.boolean(),
    }),
  ),
  'host.forward_closed': host(true, byHost.extend({ forwardId: ForwardIdSchema })),
  'host.mirror_state_changed': host(
    true,
    z.strictObject({
      sessionId: SessionIdSchema,
      from: label,
      to: label,
      reason: z
        .enum([
          'invalid_page',
          'foreign_id',
          'session_unknown',
          'data_dir_changed',
          'namespace_reset',
          'host_removed',
          'mode_changed',
        ])
        .optional(),
    }),
  ),
  'host.autonomy_changed': audit(
    host(true, byHost.extend({ enabled: z.boolean(), bootService: z.enum(BOOT_SERVICE_STATES) })),
  ),
  /**
   * A run of an installed automation opened entries of the host's vault. References only. Without a
   * run it was the listener or the poller of the automation.
   */
  'host.vault_used': audit(
    host(
      true,
      byHost.extend({
        runId: RunIdSchema.optional(),
        automationId: AutomationIdSchema,
        refs: z.array(z.string().max(256)).min(1).max(256),
      }),
    ),
  ),
  'host.automation_install_changed': host(
    true,
    byHost.extend({
      automationId: AutomationIdSchema,
      from: z.enum(HOST_INSTALL_STATES),
      to: z.enum(HOST_INSTALL_STATES),
      /** Once when the host did not take the order for a day (L24b §4.8 note 1). `from` is `to`. */
      waiting: z.enum(['install', 'update', 'pause', 'resume', 'uninstall']).optional(),
      /** The host had it and has it no more. Koda sends it again. `from` is `to`. */
      lost: z.literal(true).optional(),
    }),
  ),
  'host.runtime_installed': host(
    false,
    byHost.extend({ kind: z.enum(MANAGED_RUNTIMES), version: label }),
  ),
  'host.platform_detected': host(
    false,
    byHost.extend({
      platform: z.enum(['posix', 'windows']),
      driver: label,
      windowsTier: z.int().min(1).max(3).optional(),
    }),
  ),
  'host.link_auth_failed': audit(host(true, byHost.extend({ side: z.enum(['desktop', 'host']) }))),
  'host.deferred_needs_user': host(
    true,
    byHost.extend({
      callId: z.string().min(1).max(64),
      service: label,
      runId: RunIdSchema,
      code: ErrorCodeSchema,
    }),
  ),
  'host.deferred_resolved': host(
    true,
    byHost.extend({
      callId: z.string().min(1).max(64),
      outcome: z.enum(['applied', 'discarded']),
    }),
  ),
  'host.abandoned': audit(host(true, byHost.extend({ revoked: Count, manual: Count }))),
  /** The host says so when it is back (L24b §5.33.8). */
  'host.vault_orphan_deleted': host(true, byHost.extend({ at: z.iso.datetime() })),

  /** A row of a host that does not add up: another model, or more than Koda expects (L21 §5.12). */
  'usage.mirror_flagged': producer('L21 §5.12')(
    true,
    z.strictObject({
      hostId,
      runId: RunIdSchema,
      usageEventId: z.string().min(1).max(64),
      reason: z.enum(['model_not_in_bundle', 'cost_mismatch']),
    }),
  ),
} as const;
