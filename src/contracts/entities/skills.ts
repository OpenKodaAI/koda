import { BlobIdSchema } from './storage';
import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import { IntegrationIdSchema } from './agent-parts';
import { Sha256Schema } from './uploads';

export const SkillIdSchema = z.union([
  idSchema('skl'),
  z
    .string()
    .max(60)
    .regex(/^skl_builtin_[a-z0-9]+(-[a-z0-9]+)*$/),
]);
export const SkillSlugSchema = z
  .string()
  .min(1)
  .max(48)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
export const SkillPlacementSchema = z.discriminatedUnion('scope', [
  z.strictObject({ scope: z.literal('global') }),
  z.strictObject({ scope: z.literal('agent'), agentId: idSchema('agt') }),
]);
const file = z.strictObject({
  name: z.string().min(1).max(512),
  sizeBytes: z.int().nonnegative(),
  script: z.boolean().optional(),
  executable: z.boolean().optional(),
});
const tools = z.array(IntegrationIdSchema).max(64);
export const SkillFormSchema = z.strictObject({
  name: SkillSlugSchema,
  title: z.string().min(1).max(80),
  description: z.string().min(12).max(1024),
  instructions: z.string().max(100_000),
  files: z.array(file).max(50),
  tools,
  scope: z.enum(['agent', 'global']),
  agentId: idSchema('agt').optional(),
});
export const SkillSchema = SkillFormSchema.extend({
  id: SkillIdSchema,
  updatedAt: z.iso.datetime(),
  source: z.enum(['built-in', 'custom', 'imported']),
  version: z.int().positive(),
  scriptsTrusted: z.boolean(),
  available: z.boolean(),
  missingTools: tools,
});
const history = z.strictObject({
  version: z.int().positive(),
  author: z.enum(['user', 'agent', 'import', 'external', 'built-in']),
  createdAt: z.iso.datetime(),
  note: z.string().max(1024).nullable(),
});
/** What a CLI, a command or a person changed in the working copy of a skill, kept aside (L12 §5.6). */
const externalEdit = z.strictObject({
  root: z.string().min(1).max(4096),
  /** The version that the copy was made of; an edit of an older one can only be discarded. */
  version: z.int().positive(),
  detectedAt: z.iso.datetime(),
});
export const SkillDetailSchema = SkillSchema.extend({
  versions: z.array(history),
  /** The oldest edit of each folder that still waits for an answer; empty away from this computer. */
  externalEdits: z.array(externalEdit).max(50),
  required: z
    .array(
      z.strictObject({
        integrationId: IntegrationIdSchema,
        granted: z.boolean(),
        connected: z.boolean(),
      }),
    )
    .max(64),
});
export const ReviewSkillSchema = SkillFormSchema.omit({ agentId: true, scope: true }).extend({
  files: z
    .array(
      file.extend({
        script: z.boolean(),
        sha256: Sha256Schema,
        textBlobId: BlobIdSchema.optional(),
        text: z
          .string()
          .max(5 * 1024 * 1024)
          .optional(),
      }),
    )
    .max(50),
  suggestedName: SkillSlugSchema.optional(),
  secretDetected: z.boolean(),
});
export const SkillImportReviewSchema = z.strictObject({
  importId: idSchema('imp'),
  skills: z.array(ReviewSkillSchema).max(20),
});
export type Skill = z.infer<typeof SkillSchema>;
export type SkillForm = z.infer<typeof SkillFormSchema>;
export type SkillPlacement = z.infer<typeof SkillPlacementSchema>;
export type SkillDetail = z.infer<typeof SkillDetailSchema>;
export type ReviewSkill = z.infer<typeof ReviewSkillSchema>;
export type SkillImportReview = z.infer<typeof SkillImportReviewSchema>;
