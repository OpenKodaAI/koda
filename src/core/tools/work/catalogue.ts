import type * as z from 'zod';
import type { ApprovalDetails } from '@koda/contracts/entities/approval';
import type { ToolClass, ToolGroup } from '@koda/contracts/entities/tool';
import {
  DEFAULT_MAX_RESULT_TOKENS,
  GROUP_TIMEOUTS,
  defineTool,
  type AnyToolSpec,
  type AvailabilityCtx,
  type ToolCtx,
  type ToolResult,
} from '../registry/spec';
import { workToolInputs, type WorkToolInputs, type WorkToolName } from './inputs';

/**
 * The 20 tools with which an agent handles tasks, routines, channels and other agents (L08 §5.10,
 * L17 §3.4, L18 §5.15, L19 §3.3, §3.5). This file owns name, input, class and description. The module
 * that owns the effect passes a `WorkTool`; until then the tool is not registered, so no model sees
 * it and no definition row exists.
 */

/** What an owner adds to a declaration. Its result says whether what it read is untrusted. */
export interface WorkTool<N extends WorkToolName> {
  /** Such as "only the lead" or "only a worker" (L19 §3.3). Absent: every run. */
  available?(ctx: AvailabilityCtx): boolean;
  /** Everything that the call would write, as rows of the card of its question (L19 §3.5). */
  about?(input: z.output<WorkToolInputs[N]>, agentId: string | null): ApprovalDetails['rows'];
  execute(input: z.output<WorkToolInputs[N]>, ctx: ToolCtx): Promise<ToolResult>;
}
export type WorkTools = { [N in WorkToolName]?: WorkTool<N> };

interface Declaration {
  group: ToolGroup;
  classes: readonly ToolClass[];
  persistence?: 'routine' | 'instructions';
  view: 'tool' | 'block';
  /** Waits for another run, so it has no limit of its own: that run's limits end it. */
  waits?: true;
  description: string;
}

/** As long as the inputs that wait for a person (`compose/runner-tools.ts`). */
const WAITING_MS = 25 * 3_600_000;

const task = { group: 'tasks', view: 'tool' } as const;
const routine = { group: 'routines', view: 'tool' } as const;
const savedRoutine = { ...routine, classes: ['write'], persistence: 'routine' } as const;
/** Asks in every mode: what it makes stays, and acts later. */
const team = { group: 'delegation', view: 'block', persistence: 'instructions' } as const;
/** Inert: each call of the worker it starts is judged on its own. */
const channel = { group: 'channel', view: 'block', classes: [] } as const;

export const WORK_TOOL_DECLARATIONS: Readonly<Record<WorkToolName, Declaration>> = {
  task_create: {
    ...task,
    classes: ['write'],
    view: 'block',
    description:
      'Create a task on the board. It may name an agent, but it never starts one. At most 20 per run.',
  },
  task_update: {
    ...task,
    classes: ['write'],
    description:
      'Change a task: title, description, state, priority, labels, due date, subtasks or assignee. A state that needs the person also needs waiting_reason. subtasks replaces the whole list.',
  },
  task_comment: {
    ...task,
    classes: ['write'],
    description: 'Write a comment on a task. It starts no run. @you in it calls the person.',
  },
  task_list: {
    ...task,
    classes: ['read'],
    description: 'List tasks, with a filter when useful. Pass the cursor to read the next page.',
  },
  task_get: {
    ...task,
    classes: ['read'],
    description: 'Read one task with its subtasks, links and recent history.',
  },
  routine_list: {
    ...routine,
    classes: ['read'],
    description: 'List your own routines with their trigger, next run and author.',
  },
  routine_create: {
    ...savedRoutine,
    description:
      'Create a routine of your own that runs an instruction on a schedule, an event or a webhook. An event or webhook routine stays paused until the person confirms it.',
  },
  routine_update: {
    ...savedRoutine,
    description:
      'Change the name, instruction or trigger of one of your routines. A change to an event or webhook routine pauses it until the person confirms it.',
  },
  routine_delete: { ...savedRoutine, description: 'Delete one of your routines.' },
  routine_run_now: {
    ...routine,
    classes: ['write'],
    description: 'Start one of your routines now, once.',
  },
  channel_assign: {
    ...channel,
    description:
      'Give a member of this channel a part of the request. Set synthesize to get its result back and answer for everyone.',
  },
  channel_transfer: {
    ...channel,
    description:
      'Hand the whole request to a member, with a note. Your run ends and the member answers in the channel.',
  },
  channel_reply: {
    ...channel,
    description: 'Post a message in the channel and keep working.',
  },
  channel_result: {
    ...channel,
    description: 'Post your result in the channel and finish the work you were given.',
  },
  channel_cancel: {
    ...channel,
    description: 'Cancel work you gave to a member for this request, with the reason.',
  },
  delegate: {
    group: 'delegation',
    classes: [],
    view: 'block',
    waits: true,
    description:
      'Give a self-contained part of the work to another agent, or to a helper without a name, and wait for its result. The other side sees only the instruction, so include everything it needs.',
  },
  team_list: {
    group: 'delegation',
    view: 'tool',
    classes: ['read'],
    description:
      'List the agents of the user and the channels you are in, with their ids. Use it before you create an agent or a channel, so you do not make one twice.',
  },
  agent_create: {
    ...team,
    classes: ['write'],
    description:
      'Create one or more new agents for the user, only when the user asks for it. Put all agents of one request in one call: the user answers once. Write the instructions as you would want to be briefed: what the agent does, how, and when to ask. It starts with your model, without connected apps, and the user can change all of it later.',
  },
  channel_create: {
    ...team,
    classes: ['write'],
    description:
      'Create a channel, a conversation with several agents, only when the user asks for it. You are always a member. The lead answers messages that name nobody: you, unless lead_agent_id names another member.',
  },
  channel_invite: {
    ...team,
    classes: ['write'],
    description:
      'Add agents to a channel you are in, only when the user asks for it. Get the ids from team_list.',
  },
};

export const WORK_TOOL_NAMES = Object.keys(WORK_TOOL_DECLARATIONS) as WorkToolName[];

/** The specs of the tools whose owner is given. */
export function workTools(owners: WorkTools): AnyToolSpec[] {
  return WORK_TOOL_NAMES.flatMap((name) => {
    const owner = owners[name];
    return owner ? [specOf(name, owner)] : [];
  });
}

function specOf<N extends WorkToolName>(name: N, owner: WorkTool<N>): AnyToolSpec {
  const { group, classes, persistence, view, waits, description } = WORK_TOOL_DECLARATIONS[name];
  // The entry of `name` is the schema whose output `WorkTool<N>` takes.
  const input = workToolInputs[name] as unknown as z.ZodType<z.output<WorkToolInputs[N]>>;
  return defineTool({
    name,
    group,
    origin: 'native',
    description,
    input,
    classes,
    ...(persistence ? { persistence } : {}),
    ...(owner.about
      ? { about: (value: unknown, agentId: string | null) => aboutOf(name, owner, value, agentId) }
      : {}),
    taints: false,
    timeout: waits ? { defaultMs: WAITING_MS, maxMs: WAITING_MS } : GROUP_TIMEOUTS.meta,
    maxResultTokens: DEFAULT_MAX_RESULT_TOKENS,
    concurrency: classes.includes('read') || waits ? 'parallel' : 'serial',
    deferred: false,
    view: { kind: view, labelKey: 'tool.label.used', activityKey: 'tool.activity.using' },
    available: (ctx) => owner.available?.(ctx) ?? true,
    execute: (value, ctx) => owner.execute(value, ctx),
  });
}

/** Stored arguments can be cut or redacted: then the card names the tool, as for any other. */
function aboutOf<N extends WorkToolName>(
  name: N,
  owner: WorkTool<N>,
  value: unknown,
  agentId: string | null,
): ApprovalDetails['rows'] {
  const parsed = workToolInputs[name].safeParse(value);
  if (!parsed.success) return [];
  return owner.about?.(parsed.data as z.output<WorkToolInputs[N]>, agentId) ?? [];
}
