import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import { Sha256Schema } from './uploads';

export const MemoryIdSchema = idSchema('mem');
export const MemoryKindSchema = z.enum(['fact', 'preference', 'project', 'feedback']);
export const MemoryScopeSchema = z.enum(['agent', 'workspace']);
export const MemoryTextSchema = z.strictObject({
  kind: MemoryKindSchema,
  title: z.string().min(1).max(120),
  content: z.string().min(1).max(4000),
});
export const ProvenanceSchema = z.strictObject({
  agentId: idSchema('agt').optional(),
  runId: idSchema('run').optional(),
  sessionId: idSchema('ses').optional(),
  conversationId: idSchema('cnv').optional(),
  messageId: idSchema('msg').optional(),
  approvalId: idSchema('apr').optional(),
});
export const MemoryEntrySchema = MemoryTextSchema.extend({
  id: MemoryIdSchema,
  source: z.enum(['user', 'agent', 'import']),
  scope: MemoryScopeSchema,
  agentId: idSchema('agt').optional(),
  status: z.enum(['active', 'pending', 'rejected']),
  updatedAt: z.iso.datetime(),
  pinned: z.boolean(),
  tainted: z.boolean(),
  reviewedAt: z.iso.datetime().nullable(),
  provenance: ProvenanceSchema.optional(),
  stale: z.boolean().optional(),
});
export const MemoryRevisionSchema = MemoryTextSchema.extend({
  rev: z.int().positive(),
  changedBy: z.enum(['user', 'agent', 'consolidation']),
  runId: idSchema('run').optional(),
  at: z.iso.datetime(),
});
export const PausedEstimateSchema = z.strictObject({
  purpose: z.enum(['ocr', 'transcription', 'embedding']).optional(),
  modelId: z.string().min(1).max(256).optional(),
  estimateId: Sha256Schema.optional(),
  pages: z.int().nonnegative().optional(),
  durationMs: z.int().nonnegative().optional(),
  reason: z.enum(['confirm', 'budget']),
  tokens: z.int().nonnegative(),
  costMicro: z.int().nonnegative().nullable(),
});
const Download = z.enum(['not-asked', 'accepted', 'declined']);
const Space = z.strictObject({
  id: idSchema('ems'),
  kind: z.enum(['local', 'provider']),
  providerId: idSchema('prv').optional(),
  model: z.string().min(1).max(512),
  modelRevision: z.string().min(1).max(512),
  dimensions: z.int().min(128).max(3072),
  state: z.enum(['active', 'building', 'retired']),
  download: Download,
  paused: PausedEstimateSchema.optional(),
});
export const EmbeddingSpaceInfoSchema = Space;
const DownloadAsset = z
  .strictObject({
    bytes: z.int().positive(),
    received: z.int().nonnegative(),
    ready: z.boolean(),
    downloading: z.boolean(),
    error: z.enum(['embedding.download_failed', 'embedding.integrity']).optional(),
  })
  .refine((asset) => asset.received <= asset.bytes);
export const EmbeddingStatusSchema = z.strictObject({
  assets: z.strictObject({ e5: DownloadAsset, ocr: DownloadAsset }).optional(),
  active: Space.nullable(),
  building: Space.extend({ progress: z.number().min(0).max(1) }).nullable(),
  mode: z.enum(['hybrid', 'text-only']),
  download: Download,
  paused: PausedEstimateSchema.optional(),
});
export type MemoryEntry = z.infer<typeof MemoryEntrySchema>;
export type MemoryRevision = z.infer<typeof MemoryRevisionSchema>;
export type MemoryKind = z.infer<typeof MemoryKindSchema>;
export type EmbeddingSpaceInfo = z.infer<typeof EmbeddingSpaceInfoSchema>;
export type EmbeddingStatus = z.infer<typeof EmbeddingStatusSchema>;
export type PausedEstimate = z.infer<typeof PausedEstimateSchema>;
