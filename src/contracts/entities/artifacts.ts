import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import { BlobIdSchema } from './storage';
import { BlobUrlSchema, Sha256Schema } from './uploads';

const count = z.int().nonnegative();
export const ArtifactIdSchema = idSchema('art');
export const ArtifactTypeSchema = z.enum([
  'sheet',
  'pdf',
  'image',
  'document',
  'markdown',
  'slides',
  'code',
  'page',
  'chart',
]);
export const ArtifactSchema = z.strictObject({
  id: ArtifactIdSchema,
  title: z.string().min(1).max(512),
  agentId: idSchema('agt'),
  kind: z.enum(['document', 'page', 'code', 'image', 'sheet', 'slides']),
  type: ArtifactTypeSchema,
  source: z.enum(['microsoft', 'google', 'plain']),
  extension: z.string().max(255),
  summary: z.string().max(4096),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  sizeBytes: count,
  origin: z
    .strictObject({
      kind: z.enum(['conversation', 'task']),
      id: z.string().min(1).max(128),
      label: z.string().max(512),
    })
    .optional(),
  path: z.string().max(32768),
  /** Only the host has the bytes. They come when somebody reads the file (L14 §5.6). */
  onHost: z.boolean().optional(),
  /** The host that keeps the file. Nothing here changes, shows or removes the file itself. */
  hostId: idSchema('hst').optional(),
  transparent: z.boolean().optional(),
  currentVersion: z.int().positive(),
  state: z.enum(['present', 'missing', 'deleted']),
});
export const ArtifactVersionSchema = z.strictObject({
  version: z.int().positive(),
  author: z.enum(['agent', 'external', 'user']),
  createdAt: z.iso.datetime(),
  sizeBytes: count,
  contentHash: Sha256Schema,
  blobId: BlobIdSchema.nullable(),
});
const block = z.union([
  z.strictObject({ kind: z.enum(['h1', 'h2', 'p']), text: z.string() }),
  z.strictObject({
    kind: z.literal('list'),
    items: z.array(z.string()),
    ordered: z.boolean().optional(),
  }),
  z.strictObject({ kind: z.literal('table'), rows: z.array(z.array(z.string())) }),
]);
const sheet = z.strictObject({
  name: z.string(),
  rows: z.array(z.array(z.union([z.string(), z.number(), z.null()])).max(50)).max(1000),
  formats: z
    .record(z.string().regex(/^[0-9]+$/), z.enum(['currency', 'percent', 'integer']))
    .optional(),
});
export const ChartSchema = z.strictObject({
  title: z.string().max(512).optional(),
  labels: z.array(z.string().max(512)).max(200),
  series: z
    .array(z.strictObject({ name: z.string().max(512), values: z.array(z.number()).max(200) }))
    .max(12),
});
export const ArtifactContentSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('sheet'), sheets: z.array(sheet).max(10) }),
  z.strictObject({ type: z.literal('pdf'), pages: z.array(z.array(block)).max(200) }),
  z.strictObject({ type: z.literal('document'), pages: z.array(z.array(block)) }),
  z.strictObject({ type: z.literal('markdown'), markdown: z.string().max(1048576) }),
  z.strictObject({
    type: z.literal('image'),
    width: count,
    height: count,
    transparent: z.boolean(),
    hue: z.number().min(0).max(360),
    src: BlobUrlSchema,
  }),
  z.strictObject({
    type: z.literal('slides'),
    slides: z.array(z.strictObject({ title: z.string(), bullets: z.array(z.string()) })).max(200),
  }),
  z.strictObject({
    type: z.literal('code'),
    language: z.string(),
    code: z.string().max(524288),
    truncated: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('page'),
    url: z.string(),
    title: z.string(),
    blocks: z.array(block),
    blobId: BlobIdSchema.optional(),
    omitted: z.array(z.string()).optional(),
  }),
  ChartSchema.extend({ type: z.literal('chart') }),
]);
export type Artifact = z.infer<typeof ArtifactSchema>;
export type ArtifactVersion = z.infer<typeof ArtifactVersionSchema>;
export type ArtifactContent = z.infer<typeof ArtifactContentSchema>;
export type ArtifactType = z.infer<typeof ArtifactTypeSchema>;
