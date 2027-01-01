import { oc } from '@orpc/contract';
import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import { PathGrantSchema } from '../schemas/path-grant';
import {
  SkillIdSchema as id,
  SkillSlugSchema,
  SkillSchema,
  SkillFormSchema as form,
  SkillDetailSchema,
  SkillImportReviewSchema,
  SkillPlacementSchema as placement,
} from '../entities/skills';
import { UploadRefSchema, BlobUrlSchema } from '../entities/uploads';
import { commandInput, commandResult, CursorSchema, OkResultSchema, page } from './common';
const agentId = idSchema('agt');
const files = z.array(UploadRefSchema).max(50).optional();
const path = z.string().min(1).max(4096);
const version = z.int().positive();
const selection = { id, version: version.optional(), approvalId: idSchema('apr').optional() };
function oneSource(input: z.infer<typeof selected>) {
  return input.version === undefined || input.approvalId === undefined;
}
const selected = z.strictObject(selection);
const saved = commandResult(SkillSchema);
const single = commandInput({ id });
export const skillsContract = {
  list: oc
    .input(
      z.strictObject({
        scope: z.enum(['global', 'agent', 'built-in']).optional(),
        agentId: agentId.optional(),
        query: z.string().max(512).optional(),
        cursor: CursorSchema.optional(),
        limit: z.int().min(1).max(500).default(500),
      }),
    )
    .output(page(SkillSchema)),
  get: oc.input(selected.refine(oneSource)).output(SkillDetailSchema),
  file: oc
    .input(selected.extend({ path }).refine(oneSource))
    .output(
      z.union([
        z.strictObject({ text: z.string().max(262144) }),
        z.strictObject({ blobUrl: BlobUrlSchema }),
      ]),
    ),
  effective: oc.input(z.strictObject({ agentId })).output(
    z.array(
      z.strictObject({
        skill: SkillSchema,
        available: z.boolean(),
        missingTools: SkillSchema.shape.missingTools,
      }),
    ),
  ),
  usage: oc.input(z.strictObject({ id })).output(z.strictObject({ agentIds: z.array(agentId) })),
  create: oc.input(commandInput({ form, files })).output(saved),
  update: oc.input(commandInput({ id, baseVersion: version, form, files })).output(saved),
  restoreVersion: oc.input(commandInput({ id, version })).output(saved),
  move: oc.input(commandInput({ id, placement })).output(saved),
  copy: oc
    .input(commandInput({ id, placement, title: form.shape.title, suffix: z.string().max(48) }))
    .output(saved),
  duplicate: oc.input(single).output(saved),
  delete: oc.input(single).output(OkResultSchema),
  restore: oc.input(single).output(OkResultSchema),
  setEnabled: oc
    .input(commandInput({ agentId, skillId: id, enabled: z.boolean() }))
    .output(OkResultSchema),
  trustScripts: oc.input(commandInput({ id, version })).output(saved),
  export: oc
    .input(commandInput({ ids: z.array(id).min(1).max(50) }))
    .output(commandResult(z.strictObject({ path }))),
  importStage: oc
    .input(commandInput({ grant: PathGrantSchema }))
    .output(commandResult(SkillImportReviewSchema)),
  importCommit: oc
    .input(
      commandInput({
        importId: idSchema('imp'),
        picks: z
          .array(
            z.strictObject({
              name: SkillSlugSchema,
              placement,
              rename: SkillSlugSchema.optional(),
              trustScripts: z.boolean(),
            }),
          )
          .min(1)
          .max(20),
      }),
    )
    .output(commandResult(z.array(SkillSchema).max(20))),
  resolveExternalEdit: oc
    .input(commandInput({ skillId: id, root: path, accept: z.boolean() }))
    .output(saved),
};
