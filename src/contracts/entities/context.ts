import * as z from 'zod';
import { SkillSlugSchema } from './skills';
import { idSchema } from '../schemas/ids';
import { BlobIdSchema } from './storage';

/**
 * Context usage and the per-turn context reference (L07 §3; M3 freeze §2.1). At M3 `ContextUsage`
 * is computed inside the Core and travels in `agents.live`; its own query (`context.usage`) and
 * compaction are M4 (L07 split, m3-work-breakdown §1.4). Mirrors `views/context.ts`.
 */

const Count = z.number().int().min(0);

export const CONTEXT_CATEGORY_IDS = [
  'messages',
  'files',
  'tools',
  'integrations',
  'instructions',
  'skills',
  'knowledge',
  'memory',
  'subagents',
  'system',
] as const;
export const ContextCategoryIdSchema = z.enum(CONTEXT_CATEGORY_IDS);

export const ContextItemSchema = z.object({
  name: z.string().max(200),
  tokens: Count,
  brand: z.string().max(64).optional(),
});

export const ContextCategorySchema = z.object({
  id: ContextCategoryIdSchema,
  tokens: Count,
  items: z.array(ContextItemSchema).max(20).optional(),
  count: Count.optional(),
});

/** Definitions loaded only on demand (L07 §5.4, L08 `tools.forSession`). */
export const DeferredContextSchema = z.object({
  id: z.enum(['tools', 'integrations', 'skills']),
  tokens: Count,
  count: Count,
});

/** `auto`, `off` or a share of the window (0.50–0.95). At M3 `auto` behaves as `off` (Q4). */
export const AutoCompactSettingSchema = z.union([
  z.literal('auto'),
  z.literal('off'),
  z.number().min(0.5).max(0.95),
]);

export const ContextUsageSchema = z.object({
  limitTokens: Count,
  autoCompactAt: AutoCompactSettingSchema,
  bufferTokens: Count,
  categories: z.array(ContextCategorySchema).max(CONTEXT_CATEGORY_IDS.length),
  deferred: z.array(DeferredContextSchema).max(3).optional(),
});

/** The `turn.context` blob of a native run's first model call (L07 §5.1.1). */
export const TurnContextRefSchema = z.object({
  runId: idSchema('run'),
  blobId: BlobIdSchema,
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  tokens: Count,
  categories: z.record(ContextCategoryIdSchema, Count),
});

/** `chat.slashCommands` item (L07 §3; views/chat.ts `SlashCommand`). Text is a message key. */
export const SlashCommandSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.union([
    z.string().regex(/^\/[a-z][a-z0-9-]{0,31}$/),
    z
      .string()
      .max(49)
      .refine(
        (value) => value.startsWith('/') && SkillSlugSchema.safeParse(value.slice(1)).success,
      ),
  ]),
  description: z.string().min(1).max(200),
});

export type ContextCategoryId = z.infer<typeof ContextCategoryIdSchema>;
export type ContextUsageEntity = z.infer<typeof ContextUsageSchema>;
export type DeferredContext = z.infer<typeof DeferredContextSchema>;
export type TurnContextRef = z.infer<typeof TurnContextRefSchema>;
export type SlashCommandEntity = z.infer<typeof SlashCommandSchema>;
