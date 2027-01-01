import { toolCallRow } from '../../tools';
import { ComputerActionClassSchema } from '@koda/contracts/entities/computer';
import type { ToolCallState } from '@koda/contracts/entities/tool';
import type { WriteTx } from '../../db';
import type { EngineCtx } from '../runs/context';

/**
 * The row of a tool call in the reply of its run (L08 §9.1). It follows `tool_calls`, so what is
 * redacted there is redacted here. A call without a message (an action in an MCP app) has none.
 */

interface CallRow {
  message_id: string;
  run_id: string;
  provider_call_id: string;
  tool_name: string;
  status: ToolCallState;
  view_kind: string;
  target: string | null;
  output_dir: string;
  result_preview: string | null;
  error_code: string | null;
  added: number | null;
  removed: number | null;
}

const PATHS: ReadonlySet<string> = new Set(['read', 'edit', 'create', 'delete']);

/** A file in the folder of the agent, from that folder. Another path stays whole. */
function shortPath({ target, view_kind: kind, output_dir: root }: CallRow): string | null {
  if (target === null || !PATHS.has(kind) || !target.startsWith(root)) return target;
  if (target === root) return '.';
  return /^[\\/]/.test(target.slice(root.length)) ? target.slice(root.length + 1) : target;
}

/**
 * What a call did in the browser or on the screen: the class of its first action (a second one only
 * looks at what changed), and the picture that the model got, which is redacted (L23 §9, R4831).
 */
function computerAction(tx: WriteTx, stepId: string, { tool_name: tool, run_id: run }: CallRow) {
  if (tool !== 'computer' && !tool.startsWith('browser_')) return {};
  const { conn } = tx;
  const actionClass = ComputerActionClassSchema.safeParse(
    conn
      .prepare(
        `select json_extract(payload, '$.class') from session_events
          where run_id = ? and step_id = ? and type = 'computer.action' order by seq limit 1`,
      )
      .pluck()
      .get(run, stepId),
  );
  const frame = conn
    .prepare(
      `select i.blob_id from tool_result_images i join tool_calls c on c.step_id = i.step_id
        where i.step_id = ? and c.status = 'done' order by i.ord limit 1`,
    )
    .pluck()
    .get(stepId) as string | undefined;
  return { actionClass: actionClass.data, frame };
}

/** Where a CLI notification of a call waits until its owner is known (`cli/tools.ts`). */
export const pendingKey = (runId: string, providerCallId: string) =>
  `runtime.pending.${runId}.${providerCallId}`;

export function stepRow(ctx: EngineCtx, tx: WriteTx, stepId: string, create: boolean): void {
  const call = tx.conn
    .prepare<[string], CallRow>(
      `select s.message_id, c.run_id, c.provider_call_id, c.tool_name, c.status, c.view_kind, c.target,
         c.result_preview, c.error_code, c.added, c.removed,
         a.output_dir
         from steps s join tool_calls c on c.step_id = s.id join agents a on a.id = c.agent_id
        where s.id = ? and s.message_id is not null`,
    )
    .get(stepId);
  if (!call) return;
  const row = toolCallRow({
    stepId,
    toolName: call.tool_name,
    status: call.status,
    viewKind: call.view_kind,
    target: shortPath(call),
    preview: call.result_preview,
    errorCode: call.error_code,
    added: call.added,
    removed: call.removed,
    ...computerAction(tx, stepId, call),
  });
  if (!row) return;
  // The CLI said that the call started before it asked Koda for permission: one row for both.
  const waiting = create
    ? tx.conn
        .prepare("select json_extract(value, '$.stepId') from kernel_meta where key = ?")
        .pluck()
        .get(pendingKey(call.run_id, call.provider_call_id))
    : undefined;
  ctx.work.row(tx, call.message_id, row, {
    create,
    replaces: typeof waiting === 'string' && waiting !== stepId ? waiting : undefined,
  });
}
