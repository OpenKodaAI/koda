import { oc } from '@orpc/contract';
import * as z from 'zod';
import {
  ConversationIdSchema,
  ConversationSchema,
  ConversationTitleSchema,
  EffortLevelSchema,
  ModelIdSchema,
} from '../entities/conversation';
import {
  MessageIdSchema,
  RunIdSchema,
  RunLiveFactsSchema,
  RunViewSchema,
} from '../entities/session';
import { idSchema } from '../schemas/ids';
import { CursorSchema, OkSchema, commandInput, commandResult, page } from './common';

/**
 * `runs.*`, `queue.continue` and the M3 conversation commands (`fork`, `switchModel`, `export`) of
 * L06 §3.1–§3.2. There is no `blocks.answer`, `runs.runAnyway`, `runs.resolveUnknown` or
 * `guardrails.extendRunBudget` (L06 §3.2). Metadata: `sessions-meta.ts`.
 */

const ByRun = { runId: RunIdSchema };

/** `runs.get` — errors: `run.not_found`. */
export const get = oc.input(z.strictObject({ id: RunIdSchema })).output(RunViewSchema);

/** `runs.listActive` — errors: none. */
export const listActive = oc
  .input(z.strictObject({ agentId: idSchema('agt').optional(), cursor: CursorSchema.optional() }))
  .output(page(RunViewSchema, 100));

/** `runs.liveFacts` (input of L10's mood) — errors: none. */
export const liveFacts = oc
  .input(z.strictObject({ agentId: idSchema('agt') }))
  .output(z.array(RunLiveFactsSchema).max(200));

/** `runs.stop` by run or the conversation's head — errors: `run.not_found`. */
export const stop = oc
  .input(z.union([commandInput(ByRun), commandInput({ conversationId: ConversationIdSchema })]))
  .output(commandResult(OkSchema));

/** `runs.pause` / `runs.resume` — errors: `run.not_found`, `run.invalid_transition`, `run.outcome_unknown`. */
export const pause = oc.input(commandInput(ByRun)).output(commandResult(RunViewSchema));
export const resume = oc.input(commandInput(ByRun)).output(commandResult(RunViewSchema));

/** `runs.promote` (queued run to the head) — errors: `run.not_found`, `run.invalid_transition`. */
export const promote = oc.input(commandInput(ByRun)).output(commandResult(RunViewSchema));

/** `runs.removeQueued` — errors: `run.not_found`, `run.invalid_transition`. */
export const removeQueued = oc.input(commandInput(ByRun)).output(commandResult(OkSchema));

/** `runs.retry` — errors: `message.not_found`, `message.not_retryable`, `run.not_found`, `conversation.read_only`. */
export const retry = oc
  .input(z.union([commandInput({ messageId: MessageIdSchema }), commandInput(ByRun)]))
  .output(commandResult(z.object({ runId: RunIdSchema, rewound: z.boolean() })));

/** `queue.continue` (after a queue pause, L06 §5.3) — errors: `conversation.not_found`. */
export const continueQueue = oc
  .input(commandInput({ conversationId: ConversationIdSchema }))
  .output(commandResult(OkSchema));

/** `conversations.fork` — errors: `message.not_found`, `fork.invalid_point`. */
export const fork = oc
  .input(
    commandInput({ fromMessageId: MessageIdSchema, title: ConversationTitleSchema.optional() }),
  )
  .output(commandResult(ConversationSchema));

/**
 * `conversations.switchModel` — errors: `conversation.not_found`, `model.unavailable`,
 * `conversation.busy`, `handoff.failed`. A crossing hop (L04 §5.9) needs a `remote_call`
 * approval from a device (`accessFor`, refused until M10; Q7).
 */
export const SwitchModelInputSchema = commandInput({
  id: ConversationIdSchema,
  modelId: ModelIdSchema,
  providerConnectionId: idSchema('prv'),
  effort: EffortLevelSchema.optional(),
});
export type SwitchModelInput = z.infer<typeof SwitchModelInputSchema>;

export const switchModel = oc
  .input(SwitchModelInputSchema)
  .output(commandResult(z.object({ conversation: ConversationSchema, handoff: z.boolean() })));

/** `conversations.export` (Markdown to the user's export folder) — errors: `conversation.not_found`. */
export const exportConversation = oc
  .input(commandInput({ id: ConversationIdSchema, format: z.literal('markdown') }))
  .output(commandResult(z.object({ path: z.string().min(1).max(4_096) })));

export const runsContract = {
  runs: { get, listActive, liveFacts, stop, pause, resume, promote, removeQueued, retry },
  queue: { continue: continueQueue },
};

/** Merged into `conversations` by `rpc/index.ts`. */
export const conversationsM3Contract = { fork, switchModel, export: exportConversation };
