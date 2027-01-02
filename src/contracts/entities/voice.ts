import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import { ModelIdSchema } from './model';

/** L14 §5.5: dictation, the model that runs on the computer itself, and the microphone. */

/** What dictates: whichever works, only this computer, or one model of a provider. */
export const DictationWithSchema = z.union([z.enum(['auto', 'local']), ModelIdSchema]);
export type DictationWith = z.infer<typeof DictationWithSchema>;

/** ISO 639-1 codes that the local model knows well enough to be offered. */
export const DICTATION_LANGUAGES = [
  ...['pt', 'en', 'es', 'fr', 'de', 'it', 'nl', 'pl', 'ru', 'uk', 'sv', 'da', 'no', 'fi', 'cs'],
  ...['ro', 'hu', 'el', 'tr', 'ca', 'id', 'vi', 'ja', 'ko', 'zh', 'ar', 'he', 'hi'],
] as const;
/** `auto` finds the language of each recording. */
export const DictationLanguageSchema = z.enum(['auto', ...DICTATION_LANGUAGES]);
export type DictationLanguage = z.infer<typeof DictationLanguageSchema>;

/** The way that a dictation takes right now. */
export const DictationRouteSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('local') }),
  z.strictObject({
    kind: z.literal('provider'),
    providerId: idSchema('prv'),
    model: z.string().min(1).max(512),
  }),
]);
export type DictationRoute = z.infer<typeof DictationRouteSchema>;

const Bytes = z.int().nonnegative();
/** The speech model of this computer. It is downloaded only after a person agreed. */
export const LocalSpeechSchema = z.strictObject({
  /** False where the runtime of the model has no build. */
  supported: z.boolean(),
  state: z.enum(['absent', 'downloading', 'failed', 'ready']),
  name: z.string().min(1).max(64),
  /** The only host that is asked for it. */
  host: z.string().min(1).max(253),
  bytes: Bytes,
  received: Bytes,
  /** Only with `failed`. What arrived is kept, and the next try goes on from there. */
  problem: z.enum(['network', 'damaged', 'no-space']).optional(),
});
export type LocalSpeech = z.infer<typeof LocalSpeechSchema>;

export const VoiceSetupSchema = z.strictObject({
  with: DictationWithSchema,
  language: DictationLanguageSchema,
  /** Null while nothing can transcribe. */
  route: DictationRouteSchema.nullable(),
  /** The connected models that can transcribe. */
  models: z.array(ModelIdSchema).max(200),
  local: LocalSpeechSchema,
  /** The connected model that reads aloud, or null. */
  speech: ModelIdSchema.nullable(),
});
export type VoiceSetup = z.infer<typeof VoiceSetupSchema>;

/**
 * What the system says about the microphone. `unsupported` is a system without this permission or
 * a Core without a desktop, `unknown` an answer that nobody knows.
 */
export const MicrophoneStateSchema = z.enum([
  'granted',
  'denied',
  'not-determined',
  'restricted',
  'unknown',
  'unsupported',
]);
export type MicrophoneState = z.infer<typeof MicrophoneStateSchema>;

/** `ask` is the question of the system, which it asks once. `settings` opens its page. */
export const MicrophoneActionSchema = z.enum(['ask', 'settings']);
export const MicrophoneAnswerSchema = z.strictObject({
  state: MicrophoneStateSchema,
  openedSettings: z.boolean(),
});
export type MicrophoneAnswer = z.infer<typeof MicrophoneAnswerSchema>;
