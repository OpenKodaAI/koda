import * as z from 'zod';
import type { MessageParams } from './errors';
import { MessageRefSchema } from './schemas/error';

/**
 * Text produced by the Core (L00 §4.5). The Core never produces user-facing prose: a field that is
 * shown to a person holds either a message key with parameters, translated by the client, or `raw`
 * text written by a model or a person and shown as is (L25 §11). Zod-backed: the renderer imports
 * the `Text` type only.
 */

/** Longest `raw` text a `Text` field carries; longer content travels as a blob or a paged query. */
export const RAW_TEXT_MAX = 65_536;

/** `{ key, params? }`: the same shape as `MessageRef` (errors.ts), strict. */
export const KeyTextSchema = MessageRefSchema.strict();

/** `{ raw }`: model or user text, never translated, never interpreted as a key. */
export const RawTextSchema = z.strictObject({ raw: z.string().max(RAW_TEXT_MAX) });

export const TextSchema = z.union([KeyTextSchema, RawTextSchema]);

export type KeyText = z.infer<typeof KeyTextSchema>;
export type RawText = z.infer<typeof RawTextSchema>;
export type Text = z.infer<typeof TextSchema>;

/** A translatable `Text`; `params` is omitted when empty. */
export function keyText(key: string, params?: MessageParams): KeyText {
  return params && Object.keys(params).length > 0 ? { key, params } : { key };
}

/** A `Text` shown verbatim. */
export function rawText(raw: string): RawText {
  return { raw };
}

export function isRawText(text: Text): text is RawText {
  return 'raw' in text;
}
