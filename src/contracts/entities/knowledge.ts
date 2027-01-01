import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import { KeyTextSchema } from '../text';
import { PausedEstimateSchema } from './memory';

export const KnowledgeBrandSchema = z.enum([
  'google-drive',
  'dropbox',
  'notion',
  'confluence',
  'github',
  'onedrive',
  'sharepoint',
  'gitlab',
  'bitbucket',
]);
export const KnowledgeIdSchema = idSchema('kno');
export const ReadImagesSchema = z.enum(['off', 'local', 'model']);
export const ExternalIdSchema = z.string().min(1).max(4096);
export const KnowledgeSelectionSchema = z
  .array(
    z.strictObject({
      externalId: ExternalIdSchema,
      name: z.string().min(1).max(512),
    }),
  )
  .min(1)
  .max(2000);
const count = z.int().nonnegative();
export const KnowledgeItemSchema = z.strictObject({
  id: KnowledgeIdSchema,
  agentId: idSchema('agt'),
  kind: z.enum(['file', 'link', 'folder', 'repo']),
  origin: z.enum(['upload', 'url', 'local-folder', 'git', 'connector']),
  name: z.string().min(1).max(200),
  location: z.string().max(8192),
  sizeBytes: count.optional(),
  status: z.enum(['indexed', 'indexing', 'failed']),
  progress: z.number().min(0).max(1).optional(),
  stage: z.enum(['fetching', 'converting', 'chunking', 'embedding']).optional(),
  addedAt: z.iso.datetime(),
  source: z
    .strictObject({ brand: KnowledgeBrandSchema, itemCount: count, sync: z.literal('daily') })
    .optional(),
  warnings: z.array(KeyTextSchema).optional(),
  skippedCount: count.optional(),
  lastSyncedAt: z.iso.datetime().optional(),
  syncing: z.boolean().optional(),
  untrusted: z.boolean(),
  paused: PausedEstimateSchema.optional(),
  readImages: ReadImagesSchema,
  ocrModelId: z.string().min(1).max(512).optional(),
  transcribeMedia: z.boolean(),
  hostCopy: z.boolean(),
  taintedFiles: count,
  needs: z.literal('connect').optional(),
  error: KeyTextSchema.optional(),
});
export const KnowledgeMediaOptions = {
  readImages: ReadImagesSchema.optional(),
  ocrModelId: KnowledgeItemSchema.shape.ocrModelId,
  transcribeMedia: z.boolean().optional(),
};
export const KnowledgeDocumentSchema = z.strictObject({
  title: z.string().max(4096),
  externalId: ExternalIdSchema,
  status: z.enum(['indexed', 'skipped', 'failed']),
  skipReason: z.string().max(256).nullable(),
  sizeBytes: count,
  tainted: z.boolean(),
  /** The file on this computer whose own mark makes the document tainted, only for this computer. */
  markedPath: z.string().min(1).max(4096).optional(),
});
export const KnowledgeSourceSchema = z.strictObject({
  brand: KnowledgeBrandSchema,
  mode: z.enum(['native', 'mcp', 'api']),
  connected: z.boolean(),
  accountIds: z.array(idSchema('acc')),
  needs: z.enum(['connect', 'api-credential', 'byo-app', 'admin-consent']).optional(),
});
export type KnowledgeItem = z.infer<typeof KnowledgeItemSchema>;
export type KnowledgeDocument = z.infer<typeof KnowledgeDocumentSchema>;
export type KnowledgeSource = z.infer<typeof KnowledgeSourceSchema>;
export type KnowledgeBrand = z.infer<typeof KnowledgeBrandSchema>;
