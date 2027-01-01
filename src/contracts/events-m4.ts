import { producer } from './event-producer';
import * as z from 'zod';
import { AgentStorageSummarySchema } from './entities/agent-parts';
import { ArtifactIdSchema, ArtifactVersionSchema } from './entities/artifacts';
import { CompactionSchema } from './entities/compaction';
import { KnowledgeIdSchema } from './entities/knowledge';
import {
  EmbeddingSpaceInfoSchema,
  MemoryEntrySchema,
  PausedEstimateSchema,
} from './entities/memory';
import { SkillDetailSchema, SkillIdSchema } from './entities/skills';
import { ErrorCodeSchema } from './schemas/error';
import { idSchema } from './schemas/id-schema';

const agent = producer('L10 §3.4');
const memory = producer('L11 §3.5');
const skill = producer('L12 §3.5');
const knowledge = producer('L13 §3.5');
const artifact = producer('L14 §3.5');
const agentId = idSchema('agt');
const status = AgentStorageSummarySchema.shape.status.unwrap();
const count = z.int().nonnegative();
const space = z.strictObject({ spaceId: EmbeddingSpaceInfoSchema.shape.id });
const reason = PausedEstimateSchema.shape.reason;
const { id: memoryId, source, scope, status: memoryStatus } = MemoryEntrySchema.shape;
const skillId = SkillIdSchema;
const skillRef = z.strictObject({ skillId, agentId: agentId.optional() });
const change = skillRef
  .extend({
    ...SkillDetailSchema.shape.versions.element.pick({ author: true, version: true }).shape,
  })
  .refine((row) => row.author !== 'agent' || row.agentId !== undefined);
const item = z.strictObject({ itemId: KnowledgeIdSchema, agentId });
const file = z.strictObject({ artifactId: ArtifactIdSchema, agentId });
const compaction = CompactionSchema.pick({
  trigger: true,
  strategy: true,
  tokensBefore: true,
  tokensAfter: true,
});

export const M4_EVENT_CATALOGUE = {
  'context.compacted': producer('L07 §3.4')(
    true,
    compaction.extend({
      compactionId: CompactionSchema.shape.id,
      sessionId: idSchema('ses'),
      boundarySeq: count,
    }),
  ),
  'agent.imported': agent(false, z.strictObject({ agentId })),
  'agent.storage_status_changed': agent(
    true,
    z.strictObject({ agentId, from: status, to: status }),
  ),
  /** Once until the folder can be used again (L10 §6). */
  'agent.output_dir_unavailable': agent(true, z.strictObject({ agentId })),
  'memory.written': memory(
    true,
    z.strictObject({
      memoryId,
      agentId: agentId.optional(),
      scope,
      source,
      status: memoryStatus,
    }),
  ),
  'memory.updated': memory(false, z.strictObject({ memoryId, agentId: agentId.optional() })),
  'memory.deleted': memory(
    false,
    z.strictObject({ ids: z.array(memoryId).max(200), by: z.enum(['user', 'agent', 'system']) }),
  ),
  'memory.cleared': memory(false, z.strictObject({ agentId, count })),
  'memory.consolidated': memory(false, z.strictObject({ agentId, merged: count, removed: count })),
  'embedding.space_building': memory(false, space),
  'embedding.space_activated': memory(false, space),
  'embedding.space_paused': memory(true, space.extend({ reason })),
  'skill.external_edit_detected': skill(
    true,
    skillRef.extend({ root: z.string().min(1).max(4096), hostId: idSchema('hst').optional() }),
  ),
  'skill.created': skill('agent-author', change),
  'skill.revised': skill('agent-author', change),
  'skill.moved': skill(false, skillRef),
  'skill.deleted': skill(false, skillRef),
  'skill.restored': skill(false, skillRef),
  'skill.enabled_changed': skill(false, z.strictObject({ skillId, agentId })),
  'skill.scripts_trusted': skill(false, skillRef),
  'skill.imported': skill(false, skillRef),
  'sync_job.changed': producer('L22 §5.6')(
    false,
    z.strictObject({
      id: z.union([
        z.literal('catalogue:models.dev'),
        z
          .string()
          .regex(
            /^(?:forge:rep|knowledge:kno|integration-events:acc|task-sync:tsl|host-(?:log|autonomy):hst)_[0-9A-HJKMNP-TV-Z]{26}$/,
          ),
      ]),
    }),
  ),
  'knowledge.index_failed': knowledge(true, item.extend({ code: ErrorCodeSchema })),
  'knowledge.budget_paused': knowledge(true, item.extend({ reason })),
  'knowledge.added': knowledge(false, item),
  'knowledge.indexed': knowledge(false, item.extend({ docCount: count, chunkCount: count })),
  'knowledge.synced': knowledge(
    false,
    item.extend({ added: count, changed: count, removed: count }),
  ),
  'knowledge.removed': knowledge(false, item),
  'artifact.created': artifact(true, file),
  'artifact.updated': artifact(
    true,
    file.extend({ version: z.int().positive(), author: ArtifactVersionSchema.shape.author }),
  ),
  'artifact.moved': artifact(true, file),
  'artifact.restored': artifact(true, file),
  'artifact.missing': artifact(true, file),
  'artifact.deleted': artifact(
    true,
    file.extend({ reason: z.enum(['user', 'purged', 'untracked']) }),
  ),
} as const;
