import * as z from 'zod';
import { ASK_FIELD_KINDS } from '@koda/contracts/lib/form-answer';

/**
 * Inputs of `ask_user` and `request_decision` (L08 §5.10 UI group).
 */

const Id = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/);
const Text = (max: number) => z.string().min(1).max(max);

const Option = z.strictObject({
  value: Text(200),
  label: Text(200),
  description: z.string().max(500).optional(),
});

export const AskFieldSchema = z
  .strictObject({
    id: Id,
    kind: z.enum(ASK_FIELD_KINDS),
    label: Text(200),
    placeholder: z.string().max(500).optional(),
    help: z.string().max(500).optional(),
    required: z.boolean().optional(),
    options: z.array(Option).min(1).max(50).optional(),
    default_value: z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]).optional(),
  })
  .refine((f) => (f.kind !== 'select' && f.kind !== 'radio') || f.options !== undefined, {
    message: 'select and radio fields need options',
    path: ['options'],
  });

const unique =
  <T>(key: (item: T) => string) =>
  (items: readonly T[]) =>
    new Set(items.map(key)).size === items.length;

export const AskUserInputSchema = z.strictObject({
  title: Text(500),
  description: z.string().max(500).optional(),
  fields: z
    .array(AskFieldSchema)
    .min(1)
    .max(12)
    .refine(
      unique((f: { id: string }) => f.id),
      'duplicate field id',
    ),
  submit_label: z.string().min(1).max(200).optional(),
});

export const DecisionOptionSchema = z.strictObject({
  id: Id,
  label: Text(200),
  description: z.string().max(500).optional(),
  tone: z.enum(['neutral', 'success', 'warning', 'danger', 'info']).optional(),
  recommended: z.boolean().optional(),
});

export const RequestDecisionInputSchema = z.strictObject({
  title: Text(500),
  description: z.string().max(500).optional(),
  details: z
    .array(z.strictObject({ label: Text(200), value: z.string().max(2_000) }))
    .max(8)
    .optional(),
  options: z
    .array(DecisionOptionSchema)
    .min(2)
    .max(6)
    .refine(
      unique((o: { id: string }) => o.id),
      'duplicate option id',
    ),
});

export type AskField = z.infer<typeof AskFieldSchema>;
export type AskUserInput = z.infer<typeof AskUserInputSchema>;
export type RequestDecisionInput = z.infer<typeof RequestDecisionInputSchema>;
