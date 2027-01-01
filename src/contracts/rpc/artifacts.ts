import { oc } from '@orpc/contract';
import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import {
  ArtifactSchema as artifact,
  ArtifactIdSchema as id,
  ArtifactTypeSchema,
  ArtifactVersionSchema,
  ArtifactContentSchema,
} from '../entities/artifacts';
import { BlobIdSchema } from '../entities/storage';
import { commandInput, commandResult, CursorSchema, OkResultSchema, page } from './common';
const agentId = idSchema('agt');
const count = z.int().nonnegative();
const path = z.string().min(1).max(32768);
const version = z.int().positive();
const file = { id, version: version.optional() };
const ids = z.array(id).min(1).max(500);
const saved = commandResult(artifact);
export const artifactsContract = {
  list: oc
    .input(
      z.strictObject({
        agentId,
        type: ArtifactTypeSchema.optional(),
        query: z.string().max(512).optional(),
        sort: z.enum(['updated', 'name', 'size', 'type']).optional(),
        cursor: CursorSchema.optional(),
        limit: z.int().min(1).max(200).default(100),
      }),
    )
    .output(page(artifact, 200).extend({ liveUpdates: z.boolean().optional() })),
  /** What the runs of a conversation and of its workers made or changed, newest first. */
  ofConversation: oc
    .input(
      z.strictObject({
        conversationId: idSchema('cnv'),
        limit: z.int().min(1).max(100).default(50),
      }),
    )
    .output(z.strictObject({ items: z.array(artifact).max(100), total: count })),
  get: oc
    .input(z.strictObject({ id }))
    .output(artifact.extend({ versions: z.array(ArtifactVersionSchema).max(20) })),
  content: oc
    .input(z.strictObject({ ...file, purpose: z.enum(['thumbnail', 'viewer']) }))
    .output(ArtifactContentSchema.nullable()),
  frameUrl: oc.input(z.strictObject(file)).output(
    z.strictObject({
      url: z
        .string()
        .max(4096)
        .regex(/^koda-artifact:\/\/[a-f0-9]{32}\/.+$/),
    }),
  ),
  open: oc.input(commandInput({ id })).output(OkResultSchema),
  reveal: oc.input(commandInput({ id })).output(OkResultSchema),
  download: oc
    .input(commandInput(file))
    .output(
      commandResult(
        z.union([
          z.strictObject({ path }),
          z.strictObject({ blobId: BlobIdSchema, name: artifact.shape.title, sizeBytes: count }),
        ]),
      ),
    ),
  rename: oc.input(commandInput({ id, title: artifact.shape.title })).output(saved),
  delete: oc
    .input(commandInput({ ids }))
    .output(commandResult(z.strictObject({ freedBytes: count }))),
  restore: oc.input(commandInput({ ids })).output(commandResult(z.array(artifact).max(500))),
  restoreVersion: oc.input(commandInput({ id, version })).output(saved),
  track: oc.input(commandInput({ agentId, path })).output(saved),
  rescan: oc
    .input(commandInput({ agentId }))
    .output(commandResult(z.strictObject({ added: count, changed: count, missing: count }))),
};
export const framesContract = {
  register: oc
    .input(
      z.discriminatedUnion('kind', [
        commandInput({
          kind: z.literal('artifact'),
          artifactVersionId: z.strictObject({ id, version }),
        }),
        commandInput({ kind: z.literal('mcp-app'), mcpResource: z.string().min(1).max(4096) }),
      ]),
    )
    .output(
      commandResult(z.strictObject({ url: z.string().regex(/^koda-frame:\/\/[a-f0-9]{32}\/$/) })),
    ),
};
