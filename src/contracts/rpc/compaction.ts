import { oc } from '@orpc/contract';
import * as z from 'zod';
import { ConversationIdSchema as conversationId } from '../entities/conversation';
import {
  ContextSectionSchema,
  ContextSnapshotSchema,
  CompactionIdSchema as compactionId,
  CompactionSchema,
} from '../entities/compaction';
import { commandInput, commandResult, CursorSchema, page } from './common';
const conversation = z.strictObject({ conversationId });
const seq = z.int().nonnegative();
export const compactionContract = {
  usage: oc.input(conversation).output(ContextSnapshotSchema),
  inspect: oc.input(conversation).output(z.array(ContextSectionSchema)),
  compactions: oc
    .input(z.strictObject({ conversationId, cursor: CursorSchema.optional() }))
    .output(page(CompactionSchema)),
  summary: oc
    .input(z.strictObject({ compactionId }))
    .output(z.strictObject({ markdown: z.string(), coversFrom: seq, coversTo: seq })),
  compact: oc.input(commandInput({ conversationId, focus: z.string().max(500).optional() })).output(
    commandResult(
      z.strictObject({
        compactionId,
        status: z.enum(['running', 'scheduled']),
      }),
    ),
  ),
};
