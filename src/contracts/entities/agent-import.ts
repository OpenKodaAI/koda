import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import { KeyTextSchema } from '../text';
import { AgentSchema, AgentStorageSummarySchema, FormKnowledgeItemSchema } from './agent';
import { KnowledgeItemSchema } from './knowledge';
import { MemoryTextSchema } from './memory';
import { ReviewSkillSchema } from './skills';
const bytes = z.int().nonnegative();
export const AgentStorageSchema = AgentStorageSummarySchema.extend({
  breakdown: z.strictObject({ artifacts: bytes, memory: bytes, knowledge: bytes, cache: bytes }),
  lastCleanedAt: z.iso.datetime().optional(),
  recountedAt: z.iso.datetime().nullable(),
});
export const ReviewTriggerSchema = z.strictObject({
  kind: z.enum(['schedule', 'event', 'webhook']),
  cron: z.string().max(512).optional(),
  tz: z.string().max(128).optional(),
  missed: z.enum(['skip', 'run-once', 'catch-up']).optional(),
  catchUpMax: z.int().min(1).max(10).optional(),
  overlap: z.enum(['skip', 'queue']).optional(),
  source: z.string().max(128).optional(),
  event: z.string().max(256).optional(),
  delivery: z.enum(['auto', 'poll', 'webhook', 'stream']).optional(),
  filter: z.string().max(512).optional(),
  scheme: z.enum(['koda', 'standard', 'github']).optional(),
});
export const ImportReviewSchema = AgentSchema.pick({
  name: true,
  role: true,
  description: true,
  mascot: true,
  modelId: true,
  tools: true,
  permissions: true,
  instructions: true,
  fallbackAllowCrossing: true,
})
  .extend({
    importId: idSchema('imp'),
    jobId: idSchema('job').optional(),
    expiresAt: z.iso.datetime(),
    modelUnavailable: z.boolean(),
    skills: z.array(ReviewSkillSchema).max(100),
    routines: z.array(
      z.strictObject({
        name: z.string(),
        instruction: z.string(),
        trigger: ReviewTriggerSchema.optional(),
      }),
    ),
    knowledge: z
      .array(
        FormKnowledgeItemSchema.extend({ origin: KnowledgeItemSchema.shape.origin.optional() }),
      )
      .max(200),
    memory: z.array(MemoryTextSchema.extend({ pinned: z.boolean() })),
    conversationCount: z.int().nonnegative(),
    conversationBytes: bytes.optional(),
    warnings: z.array(KeyTextSchema),
  })
  .strict();
export type ImportReview = z.infer<typeof ImportReviewSchema>;
export type AgentStorage = z.infer<typeof AgentStorageSchema>;
