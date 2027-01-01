import { oc } from '@orpc/contract';
import * as z from 'zod';
import {
  BridgePairingCodeSchema,
  BridgePairingsSchema,
  BridgeSettingsSchema,
  WhatsappTemplateSchema,
  ExternalUserIdSchema,
} from '../entities/chat-bridge';
import { AccountIdSchema } from '../entities/integrations';
import { OkResultSchema, commandInput, commandResult } from './common';

/**
 * `bridge.*` (L18 §3.1, §3.2, §5.14): who may talk to an agent from Telegram, Discord or WhatsApp.
 * Every procedure but `unpair` may answer `bridge.not_a_bridge`. Metadata: `automation-meta.ts`.
 */

const byAccount = { accountId: AccountIdSchema };
const limits = BridgeSettingsSchema.shape;

export const bridgeContract = {
  pairings: oc.input(z.strictObject(byAccount)).output(BridgePairingsSchema),
  /** `sensitive`: whoever sends the code is paired. */
  startPairing: oc
    .input(commandInput({ ...byAccount, isOwner: z.boolean() }))
    .output(commandResult(BridgePairingCodeSchema)),
  /** Errors: `bridge.not_paired`. */
  unpair: oc
    .input(commandInput({ ...byAccount, externalUserId: ExternalUserIdSchema }))
    .output(OkResultSchema),
  /**
   * Voice notes leave this computer, so turning `transcribeVoice` on needs `acknowledge`; the Core
   * answers `rpc.invalid_input` without it. A template for an account
   * that is not WhatsApp is `rpc.invalid_input` too. Errors: `bridge.transcription_unavailable`.
   */
  setSettings: oc
    .input(
      commandInput({
        ...byAccount,
        transcribeVoice: z.boolean().optional(),
        acknowledge: z.literal(true).optional(),
        senderHourlyLimit: limits.senderHourlyLimit.optional(),
        senderQueueLimit: limits.senderQueueLimit.optional(),
        whatsappTemplate: WhatsappTemplateSchema.nullable().optional(),
      }),
    )
    .output(commandResult(BridgeSettingsSchema)),
};
