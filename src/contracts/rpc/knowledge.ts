import { oc } from '@orpc/contract';
import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import { PathGrantSchema as grant } from '../schemas/path-grant';
import { KnownErrorCodeSchema } from '../schemas/error';
import { KeyTextSchema } from '../text';
import {
  KnowledgeIdSchema as id,
  KnowledgeItemSchema as item,
  KnowledgeDocumentSchema,
  KnowledgeSourceSchema,
  KnowledgeBrandSchema as brand,
  KnowledgeSelectionSchema as selection,
  KnowledgeMediaOptions as mediaOptions,
  ExternalIdSchema as externalId,
} from '../entities/knowledge';
import { Sha256Schema, UploadIdSchema, UploadRefSchema } from '../entities/uploads';
import { commandInput, commandResult, CursorSchema, OkResultSchema, page } from './common';

const agentId = idSchema('agt');
const accountId = idSchema('acc');
const docs = page(KnowledgeDocumentSchema, 200);
const url = z.string().min(1).max(8192);
const saved = commandResult(item);
const repo = z.union([
  z.strictObject({ grant }),
  z.strictObject({ url, accountId: accountId.optional() }),
]);
const skipped = z.strictObject({
  uploadId: UploadIdSchema,
  code: KnownErrorCodeSchema,
  existingId: id.optional(),
});
export const knowledgeContract = {
  list: oc.input(z.strictObject({ agentId })).output(z.array(item).max(200)),
  get: oc.input(z.strictObject({ id })).output(
    item.extend({
      docs,
      warnings: z.array(KeyTextSchema),
      skipped: z.int().nonnegative(),
      nextSyncAt: z.iso.datetime().nullable(),
      /** What a person picked at the source, and with which account. */
      selection: selection.optional(),
      accountId: accountId.optional(),
    }),
  ),
  docs: oc
    .input(
      z.strictObject({
        id,
        cursor: CursorSchema.optional(),
        limit: z.int().min(1).max(200).default(200),
        /** Only the documents of files that were written after untrusted content. */
        tainted: z.literal(true).optional(),
      }),
    )
    .output(docs),
  sourceBrowse: oc
    .input(z.strictObject({ brand, accountId, parentId: externalId.optional() }))
    .output(
      z.strictObject({
        entries: z.array(
          z.strictObject({
            externalId,
            name: z.string().max(512),
            kind: z.enum(['folder', 'page', 'repo', 'file', 'site', 'drive']),
            itemCount: z.int().nonnegative().optional(),
          }),
        ),
      }),
    ),
  sources: oc.input(z.strictObject({})).output(z.array(KnowledgeSourceSchema)),
  chunk: oc.input(z.strictObject({ itemId: id, chunk: z.int().nonnegative() })).output(
    z.strictObject({
      title: z.string(),
      headingPath: z.array(z.string()),
      text: z.string(),
      url: url.optional(),
    }),
  ),
  addFiles: oc
    .input(
      commandInput({ agentId, uploads: z.array(UploadRefSchema).min(1).max(200), ...mediaOptions }),
    )
    .output(
      commandResult(
        z.strictObject({
          items: z.array(item).max(200),
          skipped: z.array(skipped).max(200),
        }),
      ),
    ),
  addLink: oc.input(commandInput({ agentId, url })).output(saved),
  addFolder: oc
    .input(
      commandInput({ agentId, grant, include: z.array(z.string().max(512)).max(2000).optional() }),
    )
    .output(saved),
  addRepo: oc
    .input(commandInput({ agentId, source: repo, ref: z.string().max(1024).optional() }))
    .output(saved),
  connect: oc.input(commandInput({ agentId, brand, accountId, selection })).output(saved),
  updateSelection: oc.input(commandInput({ id, selection })).output(saved),
  retry: oc.input(commandInput({ id })).output(saved),
  syncNow: oc.input(commandInput({ id })).output(saved),
  remove: oc.input(commandInput({ ids: z.array(id).min(1).max(200) })).output(OkResultSchema),
  setUntrusted: oc.input(commandInput({ id, untrusted: z.boolean() })).output(saved),
  resume: oc
    .input(
      commandInput({ id, confirmEstimate: z.literal(true), estimateId: Sha256Schema.optional() }),
    )
    .output(saved),
  setMediaReading: oc
    .input(
      commandInput({
        id,
        reread: z.literal(true).optional(),
        ...mediaOptions,
      }),
    )
    .output(saved),
  acceptOcrDownload: oc.input(commandInput({})).output(OkResultSchema),
  setHostCopy: oc.input(commandInput({ id, enabled: z.boolean() })).output(saved),
};
