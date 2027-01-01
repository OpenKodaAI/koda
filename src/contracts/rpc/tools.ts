import { eventIterator, oc } from '@orpc/contract';
import * as z from 'zod';
import { DeferredContextSchema } from '../entities/context';
import { SessionIdSchema, StepIdSchema } from '../entities/session';
import {
  AgentInputIdSchema,
  agentInputAnswer,
  isOneAnswer,
  ShellJobOutputItemSchema,
  ShellJobViewSchema,
  ToolCallOutputSchema,
  ToolCallViewSchema,
  ToolClassSchema,
  ToolDefinitionDetailSchema,
  ToolDefinitionViewSchema,
  ToolNameSchema,
  ToolOriginSchema,
} from '../entities/tool';
import { defineTopics, type ProcedureMeta } from '../procedure-meta';
import { idSchema } from '../schemas/ids';
import { scopedTopic } from '../topics';
import {
  CursorSchema,
  OkSchema,
  StreamIdSchema,
  commandInput,
  commandResult,
  page,
} from './common';

/**
 * L08 §3 (M3): `tools.*`, `toolCalls.*`, `shellJobs.*`, `toolInputs.answer`. L08's inputs win over
 * the breakdown's sketch (R108). `toolInputs.answer` of an `sfm_` form is `secrets.submitRequested`
 * (L03), unchanged; `tools.setOverride` is a covered write (fails `vault.locked` on a widening).
 */

export const TOOLS_PAGE = { default: 50, max: 100 } as const;
export const OUTPUT_PAGE_MAX = 262_144;

/** `tools.list` — errors: none. */
export const list = oc
  .input(
    z.strictObject({
      agentId: idSchema('agt').optional(),
      origin: ToolOriginSchema.optional(),
      query: z.string().min(1).max(200).optional(),
      cursor: CursorSchema.optional(),
      limit: z.number().int().min(1).max(TOOLS_PAGE.max).default(TOOLS_PAGE.default),
    }),
  )
  .output(page(ToolDefinitionViewSchema, TOOLS_PAGE.max));

/** `tools.get` — errors: `tool.not_found`. */
export const get = oc
  .input(z.strictObject({ name: ToolNameSchema }))
  .output(ToolDefinitionDetailSchema);

/** `tools.forSession` — errors: `session.not_found`. */
export const forSession = oc.input(z.strictObject({ sessionId: SessionIdSchema })).output(
  z.object({
    loaded: z.array(ToolNameSchema).max(500),
    deferred: z.array(DeferredContextSchema).max(3),
  }),
);

/** `tools.setOverride` — errors: `tool.not_found`, `tool.override_narrows_native`, `vault.locked`. */
export const setOverride = oc
  .input(
    commandInput({
      name: ToolNameSchema,
      enabled: z.boolean().optional(),
      classes: z.array(ToolClassSchema).max(9).nullable().optional(),
      deferred: z.boolean().nullable().optional(),
    }),
  )
  .output(commandResult(ToolDefinitionViewSchema));

/** `toolCalls.get` — errors: `tool.call_not_found`. */
export const getCall = oc
  .input(z.strictObject({ stepId: StepIdSchema }))
  .output(ToolCallViewSchema);

/** `toolCalls.output` (redacted stored result) — errors: `tool.call_not_found`. */
export const output = oc
  .input(
    z.strictObject({
      stepId: StepIdSchema,
      offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(OUTPUT_PAGE_MAX).default(65_536),
    }),
  )
  .output(ToolCallOutputSchema);

/** `shellJobs.list` — errors: none. */
export const listJobs = oc
  .input(z.strictObject({ sessionId: SessionIdSchema, cursor: CursorSchema.optional() }))
  .output(page(ShellJobViewSchema, 100));

/** `shellJobs.kill` — errors: `tool.job_not_found`. */
export const kill = oc
  .input(commandInput({ jobId: idSchema('shj') }))
  .output(commandResult(OkSchema));

/** `shellJobs.output` (redacted chunks, then the exit) — errors: `tool.job_not_found`. */
export const jobOutput = oc
  .input(
    z.strictObject({
      jobId: idSchema('shj'),
      after: z.number().int().min(0).default(0),
      streamId: StreamIdSchema.optional(),
    }),
  )
  .output(eventIterator(ShellJobOutputItemSchema));

export { AgentInputIdSchema };

/**
 * `toolInputs.answer`: exactly one of `optionId` (decision) or `values` (form) — errors:
 * `tool.input_not_pending`, `tool.input_invalid`, `tool.input_already_answered`.
 */
export const answer = oc
  .input(
    commandInput({
      requestId: AgentInputIdSchema,
      ...agentInputAnswer,
    }).refine(isOneAnswer, { message: 'exactly one of optionId or values' }),
  )
  .output(commandResult(OkSchema));

export const toolsContract = {
  tools: { list, get, forSession, setOverride },
  toolCalls: { get: getCall, output },
  shellJobs: { list: listJobs, kill, output: jobOutput },
  toolInputs: { answer },
};

const SINCE = '0.4';
const SMALL_INPUT = 4_096;
const read = { kind: 'query', access: 'remote-allowed', scope: 'read', since: SINCE } as const;

/** `jobs:<ses_id>` when the input names a session; the `tools` collection otherwise. */
function jobsTopic(input: { sessionId?: unknown }): readonly string[] {
  const id = input.sessionId;
  return typeof id === 'string' && id.startsWith('ses_') ? [scopedTopic('jobs', id)] : ['tools'];
}

export const toolsMeta = {
  'tools.list': { ...read, topics: () => ['tools'] },
  'tools.get': { ...read, topics: () => ['tools'] },
  'tools.forSession': { ...read, topics: () => ['tools', 'conversations'] },
  'tools.setOverride': {
    kind: 'command',
    access: 'local-only',
    since: SINCE,
    maxInputBytes: SMALL_INPUT,
  },
  'toolCalls.get': { ...read, topics: () => ['conversations'] },
  'toolCalls.output': { ...read, topics: () => ['conversations'] },
  'shellJobs.list': { ...read, topics: defineTopics(jobsTopic) },
  /** A kill only narrows (L02 §5.12). */
  'shellJobs.kill': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'chat',
    since: SINCE,
    idempotent: true,
    allowedWhileDraining: true,
    allowedAtCriticalDisk: true,
    maxInputBytes: SMALL_INPUT,
  },
  'shellJobs.output': { kind: 'stream', access: 'remote-allowed', scope: 'read', since: SINCE },
  /** Answering `form` and `decision` blocks is scope `approve` (L24 §5.6). */
  'toolInputs.answer': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'approve',
    since: SINCE,
    maxInputBytes: 65_536,
  },
} as const satisfies Record<string, ProcedureMeta>;
