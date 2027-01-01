import { eventIterator, oc } from '@orpc/contract';
import * as z from 'zod';
import { HostIdSchema } from '../entities/automation-runs';
import {
  DeviceLifetimeSchema,
  DeviceIdSchema,
  DeviceNameSchema,
  DeviceScopesSchema,
  DeviceViewSchema,
  PairingIdSchema,
  PairingProgressSchema,
  PairingTokenSchema,
  PushSubscriptionSchema,
  RemoteConfigSchema,
  RemoteStatusSchema,
  SasSchema,
  UserVerificationSchema,
  WebauthnRegistrationSchema,
} from '../entities/remote';
import { idSchema } from '../schemas/ids';
import { DEVICE_PLATFORMS } from '../views/remote';
import { OkResultSchema, StreamIdSchema, commandInput, commandResult, streamFrame } from './common';

/** `remote.*` (L24 §3.1). Metadata: `remote-meta.ts`. */

const IsoTime = z.iso.datetime();
const status = commandResult(RemoteStatusSchema);
const device = commandResult(DeviceViewSchema);
const pairingId = PairingIdSchema;
const id = DeviceIdSchema;

export const remoteContract = {
  status: oc.input(z.strictObject({})).output(RemoteStatusSchema),
  /**
   * Errors: `remote.tls_required`, `remote.port_in_use`, `remote.tailscale_unavailable`,
   * `remote.invalid_origin`, `remote.relay_unreachable`. A change that fails keeps the old one.
   */
  configure: oc.input(commandInput(RemoteConfigSchema.shape)).output(status),
  /** Errors: those of `configure`. */
  enable: oc.input(commandInput({})).output(status),
  disable: oc.input(commandInput({})).output(status),
  /**
   * Unlocks the device that asks. Errors: `remote.verification_failed`,
   * `remote.desktop_confirm_only`, `remote.webauthn_missing`.
   */
  verify: oc
    .input(commandInput(UserVerificationSchema.shape))
    .output(commandResult(z.strictObject({ ok: z.literal(true), verifiedUntil: IsoTime }))),
  /** Without a device, every grant of the terminal ends. */
  endInputGrant: oc
    .input(commandInput({ terminalId: idSchema('trm'), deviceId: id.optional() }))
    .output(commandResult(z.strictObject({ ended: z.int().min(0) }))),
  pairing: {
    /**
     * A new pairing replaces the open one. `hostId` pairs with the room of that host (R4482).
     * Errors: `remote.disabled`, `remote.pairing_locked`, `host.not_found`,
     * `host.autonomy_requires_core`.
     */
    start: oc
      .input(
        commandInput({
          scopes: DeviceScopesSchema,
          expiresInDays: DeviceLifetimeSchema.optional(),
          hostId: HostIdSchema.optional(),
        }),
      )
      .output(
        commandResult(
          z.strictObject({
            pairingId,
            /** The text of the code. The interface draws it. */
            qr: z.string().max(2_048),
            url: z.string().max(2_048),
            expiresAt: IsoTime,
          }),
        ),
      ),
    /**
     * The key of the device is the one its handshake proved.
     * Errors: `remote.pairing_invalid`, `remote.pairing_expired`, `remote.rate_limited`.
     */
    claim: oc
      .input(
        commandInput({
          token: PairingTokenSchema,
          name: DeviceNameSchema,
          platform: z.enum(DEVICE_PLATFORMS),
        }),
      )
      .output(commandResult(z.strictObject({ pairingId, sas: SasSchema }))),
    /** Errors: `remote.pairing_invalid`. */
    approve: oc
      .input(
        commandInput({
          pairingId,
          sasConfirmed: z.literal(true),
          scopes: DeviceScopesSchema,
          expiresInDays: DeviceLifetimeSchema,
        }),
      )
      .output(device),
    reject: oc.input(commandInput({ pairingId })).output(OkResultSchema),
    /** One item now and one for each change. Ends after a final state. */
    result: oc
      .input(z.strictObject({ pairingId, streamId: StreamIdSchema.optional() }))
      .output(eventIterator(streamFrame(PairingProgressSchema, z.int().min(0)))),
    /** Errors: `remote.webauthn_invalid`, `remote.pairing_invalid`. */
    registerWebauthn: oc
      .input(commandInput({ pairingId, ...WebauthnRegistrationSchema.shape }))
      .output(OkResultSchema),
  },
  devices: {
    list: oc.input(z.strictObject({})).output(z.array(DeviceViewSchema).max(1_000)),
    /** Errors: `remote.device_not_found`, `remote.webauthn_missing`. */
    update: oc
      .input(
        commandInput({
          id,
          name: DeviceNameSchema.optional(),
          scopes: DeviceScopesSchema.optional(),
          notifications: z.boolean().optional(),
          confirmOnDevice: z.boolean().optional(),
        }),
      )
      .output(device),
    /** Errors: `remote.device_not_found`, `remote.device_revoked`. */
    renew: oc.input(commandInput({ id, days: DeviceLifetimeSchema.optional() })).output(device),
    /** Errors: `remote.device_not_found`. */
    revoke: oc.input(commandInput({ id })).output(OkResultSchema),
    /** Errors: `remote.webauthn_invalid`, `remote.webauthn_exists`, `remote.webauthn_not_allowed`. */
    registerWebauthn: oc
      .input(commandInput(WebauthnRegistrationSchema.shape))
      .output(OkResultSchema),
    /** Opens five minutes for one registration. Errors: `remote.device_not_found`, `remote.webauthn_exists`. */
    allowWebauthnRegistration: oc.input(commandInput({ id })).output(device),
    /** Errors: `remote.device_not_found`. */
    clearWebauthn: oc.input(commandInput({ id })).output(device),
  },
  push: {
    /** One subscription for each device: a new one replaces it. Errors: `remote.push_invalid`. */
    subscribe: oc.input(commandInput(PushSubscriptionSchema.shape)).output(OkResultSchema),
    unsubscribe: oc.input(commandInput({})).output(OkResultSchema),
    /** Errors: `remote.device_not_found`. */
    test: oc
      .input(commandInput({ deviceId: id }))
      .output(commandResult(z.strictObject({ delivered: z.boolean() }))),
  },
};
