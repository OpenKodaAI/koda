import * as z from 'zod';
import { InputBackendSchema } from '../computer-driver';
import { PrincipalSchema } from '../schemas/principal';
import { COMPUTER_END_REASONS, COMPUTER_KINDS, COMPUTER_PAUSES } from '../views/computer';
import {
  BrowserProfileIdSchema,
  ComputerActionClassSchema,
  ComputerSessionIdSchema,
} from './computer';
import { BlobIdSchema } from './storage';

/** How the actions reach the browser or the screen (L23 §2.2). */
export const COMPUTER_DRIVERS = [
  'native:anthropic',
  'native:openai',
  'native:google',
  'generic',
  'playwright',
] as const;

const Session = { computerSessionId: ComputerSessionIdSchema };
const MessageKey = z.string().min(1).max(200);

/**
 * `computer.*` of the session log (L23 §2.3), from which the replay and the audit read. No value of
 * the vault is here: a fill records the reference and the field.
 */
export const COMPUTER_EVENT_PAYLOADS = {
  'computer.started': z.object({
    ...Session,
    kind: z.enum(COMPUTER_KINDS),
    driver: z.enum(COMPUTER_DRIVERS),
    profileId: BrowserProfileIdSchema.optional(),
    backend: InputBackendSchema.optional(),
    display: z
      .object({
        id: z.string().min(1).max(64),
        widthPx: z.int().min(1),
        heightPx: z.int().min(1),
        scale: z.number().positive(),
      })
      .optional(),
  }),
  'computer.action': z.object({
    ...Session,
    /** Counts from 1 in its session. */
    n: z.int().min(1),
    class: ComputerActionClassSchema,
    action: z.string().min(1).max(64),
    params: z.record(z.string().max(64), z.json()),
    result: z.enum(['ok', 'denied', 'error']),
    errorCode: z.string().max(128).optional(),
    beforeFrame: BlobIdSchema.optional(),
    afterFrame: BlobIdSchema.optional(),
    durationMs: z.int().min(0),
  }),
  'computer.takeover_requested': z.object({
    ...Session,
    reasonKey: MessageKey,
    url: z.string().max(8_192).optional(),
  }),
  'computer.takeover_ended': z.object({
    ...Session,
    by: PrincipalSchema,
    afterFrame: BlobIdSchema.optional(),
  }),
  'computer.paused': z.object({ ...Session, cause: z.enum(COMPUTER_PAUSES) }),
  'computer.resumed': z.object({ ...Session, cause: z.enum(COMPUTER_PAUSES) }),
  'computer.ended': z.object({ ...Session, reason: z.enum(COMPUTER_END_REASONS) }),
} as const;
