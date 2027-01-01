import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import { KeyTextSchema } from '../text';
import { RunIdSchema, SessionIdSchema, StepIdSchema, StepStatusSchema } from './session';

/**
 * Tools, tool calls, shell jobs and agent inputs (L08 §2, §3, §4; M3 freeze §2.1). Zod-backed:
 * Core and tests import values; the renderer imports types only. Every text a person sees is a
 * message key or redacted target text; arguments and output are redacted before they get here.
 */

const IsoTime = z.iso.datetime();
const Count = z.number().int().min(0);

/** L00 §4.9 risk classes. `[]` is inert. */
export const TOOL_CLASSES = [
  'read',
  'write',
  'execute',
  'network',
  'send',
  'spend',
  'delete',
  'publish',
  'computer',
] as const;
export const ToolClassSchema = z.enum(TOOL_CLASSES);

/** L08 §2.1 `group_key`. */
export const ToolGroupSchema = z.enum([
  'files',
  'shell',
  'web',
  'ui',
  'memory',
  'knowledge',
  'skills',
  'artifacts',
  'tasks',
  'delegation',
  'channel',
  'secrets',
  'routines',
  'git',
  'forge',
  'browser',
  'computer',
  'meta',
  'mcp',
  'integration',
]);

export const ToolOriginSchema = z.enum(['native', 'mcp', 'integration', 'runtime']);

/** `^[a-z][a-z0-9_]{0,63}$` (L08 §5.1). */
export const ToolNameSchema = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);

/** L08 §3.1 `ToolDefinitionView`. */
export const ToolDefinitionViewSchema = z.object({
  name: ToolNameSchema,
  titleKey: z.string().min(1).max(200),
  /** Model-facing English (≤ 1,024 chars); shown only in the developer detail of the tool. */
  description: z.string().max(1_024),
  origin: ToolOriginSchema,
  originRef: z.string().max(128).nullable(),
  group: ToolGroupSchema,
  classes: z.array(ToolClassSchema).max(9),
  /** `classes` after the user's override (L08 §5.3 step 3). */
  effectiveClasses: z.array(ToolClassSchema).max(9),
  dynamicClasses: z.boolean(),
  taints: z.boolean(),
  deferred: z.boolean(),
  enabled: z.boolean(),
  tokenEstimate: Count,
});

/** `tools.get`: the definition plus its JSON Schema 2020-12 input schema. */
export const ToolDefinitionDetailSchema = ToolDefinitionViewSchema.extend({
  inputSchema: z.record(z.string(), z.unknown()),
});

/** `tools.setOverride` input fields (L08 §3.2): narrow-only for native tools. */
export const ToolOverrideSchema = z.object({
  enabled: z.boolean().optional(),
  classes: z.array(ToolClassSchema).max(9).nullable().optional(),
  deferred: z.boolean().nullable().optional(),
});

/** L08 §2.2 `tool_calls.status` = L06 `steps.status`. */
export const ToolCallStateSchema = StepStatusSchema;

/** L08 §4.1: the three sets whose interrupted calls end `unknown`. */
export const UnknownSetSchema = z.enum(['remote-effect', 'process', 'home-effect']);

/** `toolCalls.get` (L08 §3.1 `ToolCallDetail`). `args` is the redacted canonical JSON. */
export const ToolCallViewSchema = z.object({
  stepId: StepIdSchema,
  runId: RunIdSchema,
  sessionId: SessionIdSchema,
  toolName: z.string().min(1).max(128),
  executor: z.enum(['koda', 'runtime']),
  args: z.unknown(),
  classes: z.array(ToolClassSchema).max(9),
  status: ToolCallStateSchema,
  decision: z.enum(['allow', 'ask', 'deny']).nullable(),
  decisionReason: z.string().max(64).nullable(),
  approvalId: idSchema('apr').nullable(),
  resolution: z.enum(['happened', 'run_again', 'skip']).nullable(),
  target: z.string().max(512).nullable(),
  preview: z.string().max(2_000).nullable(),
  truncated: z.boolean(),
  resultBytes: Count.nullable(),
  timings: z.object({
    requestedAt: IsoTime,
    startedAt: IsoTime.nullable(),
    endedAt: IsoTime.nullable(),
  }),
  exitCode: z.number().int().nullable(),
  errorCode: z.string().max(128).nullable(),
});

/** `toolCalls.output` page (L08 §3.1). */
export const ToolCallOutputSchema = z.object({
  text: z.string().max(262_144),
  nextOffset: Count.nullable(),
  totalBytes: Count,
});

/** L08 §4.2 `shell_jobs.status`. */
export const ShellJobStatusSchema = z.enum(['running', 'exited', 'killed', 'lost']);

export const ShellJobViewSchema = z.object({
  id: idSchema('shj'),
  sessionId: SessionIdSchema,
  stepId: StepIdSchema,
  /** Redacted command line. */
  command: z.string().max(4_096),
  cwd: z.string().max(4_096),
  status: ShellJobStatusSchema,
  exitCode: z.number().int().nullable(),
  startedAt: IsoTime,
  endedAt: IsoTime.nullable(),
  expiresAt: IsoTime,
  outputBytes: Count,
});

/** `shellJobs.output` items: redacted chunks, then the exit (L08 §3.3). */
export const ShellJobOutputItemSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('chunk'), offset: Count, text: z.string().max(65_536) }),
  z.object({
    kind: z.literal('exited'),
    exitCode: z.number().int().nullable(),
    status: ShellJobStatusSchema,
  }),
]);

/** L08 §4.3 `agent_inputs.state`. */
export const AgentInputStateSchema = z.enum(['pending', 'answered', 'expired', 'cancelled']);

/** A pending `ask_user` (`frm_`) or `request_decision` (`dec_`) request (L08 §2.5). */
export const AgentInputViewSchema = z.object({
  id: z.string().regex(/^(frm|dec)_[0-9A-HJKMNP-TV-Z]{26}$/),
  stepId: StepIdSchema,
  runId: RunIdSchema,
  state: AgentInputStateSchema,
  title: KeyTextSchema.nullable(),
  expiresAt: IsoTime.nullable(),
});

export type ToolClass = z.infer<typeof ToolClassSchema>;
export type ToolGroup = z.infer<typeof ToolGroupSchema>;
export type ToolOrigin = z.infer<typeof ToolOriginSchema>;
export type ToolDefinitionView = z.infer<typeof ToolDefinitionViewSchema>;
export type ToolDefinitionDetail = z.infer<typeof ToolDefinitionDetailSchema>;
export type ToolOverride = z.infer<typeof ToolOverrideSchema>;
export type ToolCallState = z.infer<typeof ToolCallStateSchema>;
export type UnknownSet = z.infer<typeof UnknownSetSchema>;
export type ToolCallView = z.infer<typeof ToolCallViewSchema>;
export type ToolCallOutput = z.infer<typeof ToolCallOutputSchema>;
export type ShellJobStatus = z.infer<typeof ShellJobStatusSchema>;
export type ShellJobView = z.infer<typeof ShellJobViewSchema>;
export type ShellJobOutputItem = z.infer<typeof ShellJobOutputItemSchema>;
export type AgentInputState = z.infer<typeof AgentInputStateSchema>;
export type AgentInputView = z.infer<typeof AgentInputViewSchema>;

/** A question of an agent: `ask_user` or `request_decision` (L08 §2.5). */
export const AgentInputIdSchema = z.union([idSchema('frm'), idSchema('dec')]);

/** The option of a decision, or the values of a form. */
export const agentInputAnswer = {
  optionId: z.string().min(1).max(64).optional(),
  values: z
    .record(
      z.string().min(1).max(64),
      z.union([
        z.string().max(10_000),
        z.number(),
        z.boolean(),
        z.array(z.string().max(500)).max(50),
      ]),
    )
    .optional(),
};
export const isOneAnswer = (input: { optionId?: unknown; values?: unknown }): boolean =>
  (input.optionId === undefined) !== (input.values === undefined);
