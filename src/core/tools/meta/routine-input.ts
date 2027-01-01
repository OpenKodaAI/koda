import * as z from 'zod';
import { idSchema } from '@koda/contracts/schemas/ids';

const filter = z.string().max(512).optional();

// Only a person can elevate a payload into a request. The tool has no such field (L18 §5.15).
export const RoutineCreateSchema = z.strictObject({
  name: z.string().min(1).max(80),
  instruction: z.string().min(1).max(20_000),
  trigger: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('schedule'),
      cron: z
        .string()
        .trim()
        .regex(/^\S+(?:\s+\S+){4}$/),
      tz: z.string().min(1),
    }),
    z.strictObject({
      kind: z.literal('event'),
      source: z.string().min(1),
      event: z.string().min(1),
      accountId: idSchema('acc').optional(),
      filter,
    }),
    z.strictObject({
      kind: z.literal('webhook'),
      scheme: z.enum(['koda', 'standard', 'github']).optional(),
      filter,
    }),
  ]),
});
