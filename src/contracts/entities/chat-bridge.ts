import * as z from 'zod';
import { AccountIdSchema } from './integrations';
import { secretFieldRegistry } from './vault';

/** People paired with a Telegram, Discord or WhatsApp account (L18 §2.3, §3, §5.14). */

export const BRIDGE_LIMITS = {
  pairings: 20,
  labelMax: 80,
  hourly: { min: 1, max: 300, default: 30 },
  queue: { min: 1, max: 20, default: 5 },
} as const;

const IsoTime = z.iso.datetime();
/** The vendor's id of a person. */
export const ExternalUserIdSchema = z.string().min(1).max(128);

export const BridgeDropReasonSchema = z.enum([
  'unpaired',
  'kill-switch',
  'rate',
  'agent-archived',
  'audience',
]);

export const BridgePairingSchema = z.strictObject({
  externalUserId: ExternalUserIdSchema,
  label: z.string().max(BRIDGE_LIMITS.labelMax),
  isOwner: z.boolean(),
  pairedAt: IsoTime,
});

/** An approved WhatsApp template, by the two values that the vendor identifies it with. */
export const WhatsappTemplateSchema = z.strictObject({
  name: z.string().regex(/^[a-z0-9_]{1,512}$/),
  language: z.string().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/),
});

export const BridgeSettingsSchema = z.strictObject({
  accountId: AccountIdSchema,
  transcribeVoice: z.boolean(),
  senderHourlyLimit: z.int().min(BRIDGE_LIMITS.hourly.min).max(BRIDGE_LIMITS.hourly.max),
  senderQueueLimit: z.int().min(BRIDGE_LIMITS.queue.min).max(BRIDGE_LIMITS.queue.max),
  /** What answers after the 24-hour window. Null holds the reply. Always null for another vendor. */
  whatsappTemplate: WhatsappTemplateSchema.nullable(),
});

/**
 * What the transport last saw. `conflict`: the bot is in use elsewhere. `no-address`: WhatsApp
 * without a public address, so it only sends.
 */
export const BridgeStateSchema = z.enum([
  'off',
  'connecting',
  'online',
  'conflict',
  'no-address',
  'failed',
]);

/** `bridge.pairings`: who is paired, what was dropped and the settings the drawer edits. */
export const BridgePairingsSchema = z.strictObject({
  pairings: z.array(BridgePairingSchema).max(BRIDGE_LIMITS.pairings),
  dropped: z.partialRecord(BridgeDropReasonSchema, z.int().min(0)),
  settings: BridgeSettingsSchema,
  state: BridgeStateSchema,
  /** Telegram's privacy mode, from the bot itself. Null: no such mode, or not read yet. */
  readsGroupMessages: z.boolean().nullable(),
});

/** A one-time code. It pairs whoever sends it, so it is treated like a secret. */
export const PairingCodeSchema = z
  .string()
  .min(4)
  .max(64)
  .register(secretFieldRegistry, { secret: 'value' });

export const BridgePairingCodeSchema = z.strictObject({
  code: PairingCodeSchema,
  expiresAt: IsoTime,
  /** The agent does not answer this person until its audience is widened (§5.14 rule 2). */
  hint: z.literal('audience').optional(),
});

export type BridgeDropReason = z.infer<typeof BridgeDropReasonSchema>;
export type BridgeState = z.infer<typeof BridgeStateSchema>;
export type WhatsappTemplate = z.infer<typeof WhatsappTemplateSchema>;
export type BridgePairing = z.infer<typeof BridgePairingSchema>;
export type BridgePairings = z.infer<typeof BridgePairingsSchema>;
export type BridgeSettings = z.infer<typeof BridgeSettingsSchema>;
export type BridgePairingCode = z.infer<typeof BridgePairingCodeSchema>;
