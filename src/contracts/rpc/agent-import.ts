import { oc } from '@orpc/contract';
import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import { PathGrantSchema } from '../schemas/path-grant';
import { AgentSchema, AgentNameSchema } from '../entities/agent';
import { ImportReviewSchema, AgentStorageSchema } from '../entities/agent-import';
import { SkillSlugSchema } from '../entities/skills';
import { commandInput, commandResult, CursorSchema, OkResultSchema, page } from './common';
const id = idSchema('agt');
const importId = idSchema('imp');
const memory = z
  .array(
    z
      .string()
      .max(10)
      .regex(/^(0|[1-9][0-9]*)$/),
  )
  .max(10000);
const skills = z.array(SkillSlugSchema).max(100);
export const agentImportContract = {
  storage: oc
    .input(z.strictObject({ id, recount: z.boolean().optional() }))
    .output(AgentStorageSchema),
  export: oc
    .input(
      commandInput({
        id,
        include: z.strictObject({
          memory: z.boolean().default(false),
          knowledgeFiles: z.boolean().default(false),
        }),
      }),
    )
    .output(commandResult(z.strictObject({ path: z.string().min(1).max(32768) }))),
  importStage: oc
    .input(commandInput({ grant: PathGrantSchema }))
    .output(commandResult(ImportReviewSchema)),
  importReviews: oc
    .input(
      z.strictObject({
        jobId: idSchema('job').optional(),
        cursor: CursorSchema.optional(),
        limit: z.int().min(1).max(100).default(20),
      }),
    )
    .output(page(ImportReviewSchema, 100)),
  importCommit: oc
    .input(
      commandInput({
        importId,
        name: AgentNameSchema,
        acceptSkills: skills,
        trustScripts: skills,
        acceptMemory: z.union([z.enum(['all', 'none']), memory]),
        pinMemory: memory,
      }),
    )
    .output(commandResult(AgentSchema)),
  importDiscard: oc.input(commandInput({ importId })).output(OkResultSchema),
};
