import { oc } from '@orpc/contract';
import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import {
  MemoryIdSchema as id,
  MemoryScopeSchema as scope,
  MemoryKindSchema as kind,
  MemoryTextSchema,
  MemoryEntrySchema as entry,
  MemoryRevisionSchema,
  ProvenanceSchema,
  EmbeddingSpaceInfoSchema,
  EmbeddingStatusSchema,
} from '../entities/memory';
import { commandInput, commandResult, CursorSchema, OkResultSchema, page } from './common';

const agentId = idSchema('agt');
const ids = z.array(id).min(1).max(200);
const count = z.int().nonnegative();
const saved = commandResult(entry);
const space = commandResult(EmbeddingSpaceInfoSchema);
const patch = MemoryTextSchema.partial().extend({
  pinned: z.boolean().optional(),
  reviewed: z.literal(true).optional(),
});
export const memoryContract = {
  list: oc
    .input(
      z.strictObject({
        agentId: agentId.optional(),
        scope: z.enum(['agent', 'workspace', 'both']).default('both'),
        kind: kind.optional(),
        query: z.string().max(512).optional(),
        status: z.enum(['active', 'pending']).default('active'),
        cursor: CursorSchema.optional(),
        limit: z.int().min(1).max(100).default(50),
      }),
    )
    .output(page(entry, 100)),
  get: oc.input(z.strictObject({ id })).output(
    entry.extend({
      provenance: ProvenanceSchema,
      revisions: z.array(MemoryRevisionSchema).max(20),
    }),
  ),
  counts: oc.input(z.strictObject({ agentId })).output(
    z.strictObject({
      fact: count,
      preference: count,
      project: count,
      feedback: count,
      all: count,
      pinned: count,
      pending: count,
    }),
  ),
  embeddingStatus: oc.input(z.strictObject({})).output(EmbeddingStatusSchema),
  create: oc
    .input(
      commandInput({
        ...MemoryTextSchema.shape,
        scope,
        agentId: agentId.optional(),
        pinned: z.boolean().optional(),
      }),
    )
    .output(saved),
  update: oc.input(commandInput({ id, patch })).output(saved),
  delete: oc.input(commandInput({ ids })).output(OkResultSchema),
  clear: oc
    .input(commandInput({ agentId, confirmName: z.string().min(1).max(128) }))
    .output(commandResult(z.strictObject({ deleted: count }))),
  restoreRevision: oc.input(commandInput({ id, rev: z.int().positive() })).output(saved),
  consolidateNow: oc
    .input(commandInput({ agentId }))
    .output(commandResult(z.strictObject({ merged: count, removed: count }))),
  setEmbeddingModel: oc
    .input(
      z.discriminatedUnion('kind', [
        commandInput({ kind: z.literal('local') }),
        commandInput({
          kind: z.literal('provider'),
          providerId: idSchema('prv'),
          model: z.string().min(1).max(512),
          confirmEstimate: z.boolean().optional(),
        }),
        commandInput({ kind: z.literal('none') }),
      ]),
    )
    .output(commandResult(EmbeddingSpaceInfoSchema.nullable())),
  acceptModelDownload: oc.input(commandInput({})).output(space),
  resumeEmbedding: oc
    .input(
      commandInput({
        confirmEstimate: z.literal(true),
        expectedSpaceId: idSchema('ems').optional(),
      }),
    )
    .output(space),
  reviewImported: oc
    .input(
      commandInput({
        ids,
        action: z.enum(['accept', 'reject']),
        pin: z.array(id).max(200).optional(),
      }),
    )
    .output(commandResult(z.strictObject({ accepted: count, rejected: count }))),
};
