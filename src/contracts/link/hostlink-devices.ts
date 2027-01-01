import { oc } from '@orpc/contract';
import * as z from 'zod';
import { DeviceIdSchema, DeviceNameSchema, PairingIdSchema, SasSchema } from '../entities/remote';
import { DEVICE_PLATFORMS } from '../views/remote';
import { OkSchema, Ms, Text } from './shared';

/** A paired device answers a host while this computer is away (L24b §5.18.1, ADR 0194). */
const Key32 = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
/** The two scopes that mean something to a host. */
export const ROOM_SCOPES = ['read', 'approve'] as const;

export const RoomDeviceSchema = z.strictObject({
  deviceId: DeviceIdSchema,
  publicKey: Key32,
  name: DeviceNameSchema,
  scopes: z.array(z.enum(ROOM_SCOPES)).min(1).max(2),
  expiresAt: Ms,
});

export const hostDevices = {
  deviceRoom: {
    /**
     * The whole list each time. The host closes and forgets a device that is not in it, so an older
     * list cannot bring one back after a newer `rev`. Off forgets the devices, the room key and the
     * static key.
     */
    set: oc
      .input(
        z
          .strictObject({
            enabled: z.boolean(),
            rev: z.int().min(1),
            relayUrl: Text(2_048).startsWith('https://').nullable(),
            devices: z.array(RoomDeviceSchema).max(50),
          })
          .refine((v) => (v.enabled ? v.relayUrl !== null : v.devices.length === 0)),
      )
      .output(
        z.strictObject({
          rev: z.int().min(1),
          roomId: Key32.nullable(),
          publicKey: Key32.nullable(),
          attached: z.boolean(),
        }),
      ),
    /** The desktop makes the token and the code. The host learns the hash only. */
    openPairing: oc
      .input(z.strictObject({ pairingId: PairingIdSchema, tokenHash: Key32, expiresAt: Ms }))
      .output(OkSchema),
    /** Answers at once on a change, else after `waitMs`. */
    pairing: oc
      .input(
        z.strictObject({
          pairingId: PairingIdSchema,
          seen: z.enum(['open', 'claimed']).optional(),
          waitMs: z.int().min(0).max(20_000),
        }),
      )
      .output(
        z.discriminatedUnion('state', [
          z.strictObject({ state: z.literal('open') }),
          z.strictObject({ state: z.literal('expired') }),
          z.strictObject({
            state: z.literal('claimed'),
            publicKey: Key32,
            name: DeviceNameSchema,
            platform: z.enum(DEVICE_PLATFORMS),
            sas: SasSchema,
          }),
        ]),
      ),
    /** After the person approved (the device came with `set`) or refused. */
    closePairing: oc
      .input(z.strictObject({ pairingId: PairingIdSchema, approved: z.boolean() }))
      .output(OkSchema),
  },
};
