import * as z from 'zod';
import { DEVICE_SCOPES, type DeviceScope } from '../procedure-meta';
import { idSchema } from '../schemas/ids';
import { MessageRefSchema } from '../schemas/error';
import { REFUSED_WORDS } from '../remote-meta';
import * as views from '../views/remote';

/** Remote access and paired devices (L24 §2, §3.1). */

const IsoTime = z.iso.datetime();
const Port = z.int().min(1).max(65_535);
/**
 * The last text of the Core in the encrypted channel, before it closes with 4401. It is no message of
 * the API, so an app takes it out before its client (L24 §5.5, R4788).
 */
export const RefusedTextSchema = z.strictObject({ refused: z.enum(REFUSED_WORDS) });
export type RefusedText = z.infer<typeof RefusedTextSchema>;
export const DeviceIdSchema = idSchema('dev');
export const PairingIdSchema = idSchema('pai');
export const DeviceNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .refine((value) => !/\p{Cc}/u.test(value));
export const DeviceScopeSchema = z.enum(DEVICE_SCOPES as readonly [DeviceScope, ...DeviceScope[]]);
export const DeviceScopesSchema = z
  .array(DeviceScopeSchema)
  .min(1)
  .max(DEVICE_SCOPES.length)
  .refine((scopes) => new Set(scopes).size === scopes.length)
  /** Every device reads: a device that could answer and not see what it answers would be a trap. */
  .refine((scopes) => scopes.includes('read'));
export const DeviceDaysSchema = z.int().min(1).max(365);
/** How long a device can come back. Null: until somebody removes it (ADR 0203). */
export const DeviceLifetimeSchema = DeviceDaysSchema.nullable();
/** base64url without padding of exactly `bytes` bytes. */
export const base64Url = (bytes: number) =>
  z
    .string()
    .length(Math.ceil((bytes * 4) / 3))
    .regex(/^[A-Za-z0-9_-]+$/);
const base64UrlMax = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[A-Za-z0-9_-]+$/);

/** 32 random bytes in the QR code. It dies with the pairing. */
export const PairingTokenSchema = base64Url(32);
export const SasSchema = z.string().regex(/^[0-9]{6}$/);

export const RemoteStatusSchema = z.strictObject({
  enabled: z.boolean(),
  state: z.enum(views.REMOTE_SERVER_STATES),
  reach: z.enum(views.REMOTE_REACHES),
  urls: z.array(z.string().max(2_048)).max(32),
  port: Port,
  publicOrigin: z.string().max(2_048).optional(),
  tunnelClientHeader: z.string().max(128).optional(),
  keepAwake: z.boolean(),
  deviceLifetimeDays: DeviceLifetimeSchema,
  tls: z.strictObject({ fingerprint: z.string().max(200), expiresAt: IsoTime }).optional(),
  relay: z
    .strictObject({
      url: z.string().max(2_048),
      roomId: base64Url(32).optional(),
      state: z.enum(views.RELAY_LINK_STATES),
    })
    .optional(),
  connections: z.int().min(0),
  vapidPublicKey: base64Url(65).optional(),
  error: MessageRefSchema.strict().optional(),
});

/** The settings of L24 §2.6 except `remote.enabled`, which `remote.enable` owns. */
export const RemoteConfigSchema = z
  .strictObject({
    reach: z.enum(views.REMOTE_REACHES),
    port: z.int().min(1_024).max(65_535),
    publicOrigin: z.string().max(2_048).nullable(),
    tunnelClientHeader: z.string().max(128).nullable(),
    relayUrl: z.string().max(2_048).nullable(),
    keepAwake: z.boolean(),
    deviceLifetimeDays: DeviceLifetimeSchema,
  })
  .partial();

export const DeviceViewSchema = z.strictObject({
  id: DeviceIdSchema,
  name: z.string().max(60),
  platform: z.enum(views.DEVICE_PLATFORMS),
  scopes: z.array(DeviceScopeSchema).max(DEVICE_SCOPES.length),
  state: z.enum(['active', 'expired', 'revoked']),
  notifications: z.boolean(),
  confirmOnDevice: z.boolean(),
  webauthnRegistered: z.boolean(),
  pairedAt: IsoTime,
  lastSeenAt: IsoTime.nullable(),
  lastSource: z.string().max(256).nullable(),
  expiresAt: IsoTime.nullable(),
  current: z.boolean(),
  stranded: z.boolean().optional(),
  hostId: idSchema('hst').optional(),
});

/** What the dialog here and the device that claimed read (R4576). */
export const PairingProgressSchema = z.strictObject({
  pairingId: PairingIdSchema,
  state: z.enum(views.PAIRING_STATES),
  expiresAt: IsoTime,
  sas: SasSchema.optional(),
  name: z.string().max(60).optional(),
  platform: z.enum(views.DEVICE_PLATFORMS).optional(),
  deviceId: DeviceIdSchema.optional(),
});

/** What `navigator.credentials.create` returns, base64url (L24 §5.9). */
export const WebauthnRegistrationSchema = z.strictObject({
  credentialId: base64UrlMax(1_364),
  /** COSE. The Core reads the key of `attestationObject` and compares it. */
  publicKey: base64UrlMax(4_096),
  clientDataJSON: base64UrlMax(8_192),
  attestationObject: base64UrlMax(65_536),
});
/** What `navigator.credentials.get` returns. */
export const WebauthnAssertionSchema = z.strictObject({
  credentialId: base64UrlMax(1_364),
  clientDataJSON: base64UrlMax(8_192),
  authenticatorData: base64UrlMax(8_192),
  signature: base64UrlMax(4_096),
});

export const ChallengeIdSchema = z
  .string()
  .min(16)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/);
/** The proof of `approvals.answer` and `remote.verify`: one challenge, used once (L24 §5.9). */
export const UserVerificationSchema = z.strictObject({
  challengeId: ChallengeIdSchema,
  assertion: WebauthnAssertionSchema,
});
/** Only the view that goes to the device that made the call carries it (L24 §5.9). */
export const DeviceChallengeSchema = z.strictObject({
  challengeId: ChallengeIdSchema,
  /** SHA-256, base64url. */
  challenge: base64Url(32),
  expiresAt: IsoTime,
});

export const PushSubscriptionSchema = z.strictObject({
  endpoint: z.string().max(2_048).startsWith('https://'),
  p256dh: base64Url(65),
  auth: base64Url(16),
});

export type RemoteConfig = z.infer<typeof RemoteConfigSchema>;
export type WebauthnRegistration = z.infer<typeof WebauthnRegistrationSchema>;
export type WebauthnAssertion = z.infer<typeof WebauthnAssertionSchema>;
export type UserVerification = z.infer<typeof UserVerificationSchema>;
export type DeviceChallenge = z.infer<typeof DeviceChallengeSchema>;
