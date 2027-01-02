import * as z from 'zod';
import type { ToolCallKind, ToolCallRowEntity } from '@koda/contracts/entities/message-blocks';
import { WORK_ROWS } from '@koda/contracts/work-rows';
import type { ToolCallState } from '@koda/contracts/entities/tool';

/**
 * The view mapper of L08 §9.1 (AC 17): pure functions S's projector calls to turn `tool_calls`
 * rows into `ToolCall` rows and consecutive rows into `work` blocks. The Core emits message keys
 * (`labelKey`) and codes; the renderer translates them (L00 §4.5).
 */

export interface ToolCallRowInput {
  stepId: string;
  toolName: string;
  status: ToolCallState;
  viewKind: string;
  target: string | null;
  preview: string | null;
  errorCode: string | null;
  added: number | null;
  removed: number | null;
  /** Of an action in the browser or on the screen (L23 §9). */
  actionClass?: ToolCallRowEntity['actionClass'];
  frame?: string | undefined;
}

/** `label` is the name of the tool; the renderer shows the translation of `labelKey` instead. */
export type ToolCallRowView = ToolCallRowEntity;

const KINDS: ReadonlySet<string> = new Set([
  'read',
  'edit',
  'create',
  'delete',
  'run',
  'search',
  'web',
  'think',
  'tool',
]);

const DeferredSchema = z.object({ status: z.literal('deferred'), callId: z.string() });

const LABEL_KEYS: Record<ToolCallKind, string> = {
  read: 'tool.label.read',
  edit: 'tool.label.edited',
  create: 'tool.label.created',
  delete: 'tool.label.deleted',
  run: 'tool.label.ran',
  search: 'tool.label.searched',
  web: 'tool.label.fetched',
  think: 'tool.label.thought',
  tool: 'tool.label.used',
};

export function rowStatus(status: ToolCallState): ToolCallRowView['status'] {
  if (status === 'pending' || status === 'running' || status === 'awaiting_approval') {
    return 'running';
  }
  return status === 'done' ? 'done' : 'failed';
}

/** What a write for the desktop answers while it is away. No server knows the id of the step. */
function isDeferred({ stepId, preview }: ToolCallRowInput): boolean {
  if (!preview?.includes('"deferred"')) return false;
  try {
    return DeferredSchema.safeParse(JSON.parse(preview)).data?.callId === stepId;
  } catch {
    return false;
  }
}

/** Why a call failed: a code that the renderer translates, or what the tool of a CLI said. */
function failure({ errorCode, preview, status }: ToolCallRowInput): string {
  if (errorCode === 'runtime.tool_failed' && preview) return preview;
  return errorCode ?? `tool.state.${status}`;
}

/** `null` for `view_kind` `block` and `none` (they produce a block or nothing, §9.1). */
export function toolCallRow(input: ToolCallRowInput): ToolCallRowView | null {
  if (!KINDS.has(input.viewKind)) return null;
  const kind = input.viewKind as ToolCallKind;
  const status = rowStatus(input.status);
  let labelKey = LABEL_KEYS[kind];
  if (kind === 'run' && status === 'running') labelKey = 'tool.label.running';
  if (kind === 'web' && /search/i.test(input.toolName)) labelKey = 'tool.label.searched_web';
  if (kind === 'tool' && status === 'done' && isDeferred(input)) labelKey = 'tool.label.deferred';
  const output =
    status === 'failed'
      ? failure(input)
      : kind === 'run' || kind === 'think'
        ? (input.preview ?? undefined)
        : undefined;
  return {
    id: input.stepId,
    kind,
    label: input.toolName.slice(0, 200),
    labelKey,
    ...(input.target ? { target: input.target.slice(0, 512) } : {}),
    status,
    ...(input.added !== null && (kind === 'edit' || kind === 'create')
      ? { added: input.added }
      : {}),
    ...(input.removed !== null && kind === 'edit' ? { removed: input.removed } : {}),
    ...(output !== undefined ? { output: output.slice(0, 2000) } : {}),
    ...(input.actionClass ? { actionClass: input.actionClass } : {}),
    ...(input.frame ? { frame: input.frame } : {}),
  };
}

/** One step of a message in order: a row-producing step, or anything that closes a group. */
export type WorkItem =
  | { type: 'row'; row: ToolCallRowView; startedAt: number | null; endedAt: number | null }
  | { type: 'other' };

export interface WorkBlockView {
  type: 'work';
  durationSeconds: number;
  status: 'running' | 'done';
  calls: ToolCallRowView[];
}

/**
 * Groups consecutive rows into `work` blocks (§9.1), in order; any other item closes a group. `durationSeconds` = last `ended_at` (or
 * `now` while one is open) − first `started_at`; the last group is `running` while the run is
 * `running` or `waiting_*`.
 */
export function workBlocks(
  items: readonly WorkItem[],
  runActive: boolean,
  now: number,
): WorkBlockView[] {
  const out: WorkBlockView[] = [];
  let group: Extract<WorkItem, { type: 'row' }>[] = [];
  const close = () => {
    if (group.length === 0) return;
    const starts = group.map((g) => g.startedAt).filter((s): s is number => s !== null);
    const open = group.some((g) => g.endedAt === null);
    const ends = group.map((g) => g.endedAt).filter((e): e is number => e !== null);
    const first = starts.length > 0 ? Math.min(...starts) : null;
    const last = open ? now : ends.length > 0 ? Math.max(...ends) : null;
    out.push({
      type: 'work',
      durationSeconds:
        first === null || last === null ? 0 : Math.max(0, Math.round((last - first) / 1000)),
      status: 'done',
      calls: group.map((g) => g.row).slice(0, WORK_ROWS),
    });
    group = [];
  };
  for (const item of items) {
    if (item.type === 'row') group.push(item);
    else close();
  }
  close();
  const lastBlock = out.at(-1);
  if (runActive && lastBlock) lastBlock.status = 'running';
  return out;
}
