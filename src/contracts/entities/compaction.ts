import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import { ContextCategoryIdSchema, ContextUsageSchema } from './context';
import { Sha256Schema } from './uploads';
const count = z.int().nonnegative();
export const CompactionIdSchema = idSchema('cmp');
export const CompactionSchema = z.strictObject({
  id: CompactionIdSchema,
  trigger: z.enum(['auto', 'manual', 'window_change', 'overflow', 'inherited']),
  strategy: z.enum(['native', 'prune', 'summary', 'truncate', 'runtime']),
  status: z.enum(['running', 'applied', 'failed']),
  tokensBefore: count,
  tokensAfter: count.nullable(),
  createdAt: z.iso.datetime(),
});
export const ContextSnapshotSchema = ContextUsageSchema.extend({
  usedTokens: count.nullable(),
  source: z.enum(['provider', 'estimate', 'runtime', 'unknown']),
  managedBy: z.string().min(1).max(128).optional(),
  canCompact: z.boolean(),
  pendingCompaction: z.boolean(),
  compacting: z.boolean().optional(),
  dropped: z.array(z.strictObject({ id: z.literal('memory'), count, tokens: count })).optional(),
  lastCompaction: z
    .strictObject({ id: CompactionIdSchema, at: z.iso.datetime(), freedTokens: count })
    .optional(),
});
export const ContextSectionSchema = z.strictObject({
  section: z.int().min(1).max(13),
  hash: Sha256Schema,
  category: ContextCategoryIdSchema,
  tokens: count,
  cacheSegment: count.nullable(),
});
export type ContextSnapshot = z.infer<typeof ContextSnapshotSchema>;
export type ContextSection = z.infer<typeof ContextSectionSchema>;
export type Compaction = z.infer<typeof CompactionSchema>;
