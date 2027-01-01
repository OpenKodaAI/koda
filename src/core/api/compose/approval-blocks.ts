import * as z from 'zod';
import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import type { WriteTx } from '../../db';
import { toIso } from '../../kernel';
import type { Kernel } from './types';

/**
 * L09 §5.8.2 step 2: the message projector appends a `decision` block to the run's current agent
 * message when an approval is raised (`id` = the approval id), and sets its `resolvedOptionId`
 * when the approval resolves (the answer, or `expired` / `cancelled`). The block carries message
 * keys, never prose (AGENTS.md rule 7): `title` = `pending.approval.<kind>`, option labels
 * `pending.option.<answer>`, detail labels the approval's `labelKey`s. The renderer translates
 * them and joins the block with the `ApprovalView` by id (its pending card does already).
 *
 * The block is written after the raising transaction commits (`whenIdle`): the writer opens its
 * own transaction. An approval raised while no agent message is open (a `limit` between steps)
 * has no block; its pending card and inbox item still show it.
 */

/** The run driver's side: the open message of a run and the writer's block calls. */
export interface ApprovalBlockUi {
  messageOf(runId: string): string | null;
  appendBlock(messageId: string, block: MessageBlockEntity): number;
  updateBlock(messageId: string, index: number, block: MessageBlockEntity): void;
}

const RowSchema = z.object({
  id: z.string(),
  kind: z.string(),
  run_id: z.string().nullable(),
  session_id: z.string().nullable(),
  expires_at: z.number().nullable(),
  details: z.string(),
  options: z.string(),
  state: z.string(),
  answer: z.string().nullable(),
  session_grant: z.number().optional(),
  resolution_reason: z.string().nullable(),
});
const Details = z.array(z.object({ labelKey: z.string(), value: z.string() }));
const Options = z.array(z.string());
const Located = z.object({
  message_id: z.string(),
  payload: z.string(),
});
const BlockPayload = z.object({ index: z.number().int().nonnegative() });

/** Card flags stored among the detail rows (`approvals/rows.ts`); not shown as rows. */
const FLAG_PREFIX = 'approval.flag.';

type DecisionBlock = Extract<MessageBlockEntity, { type: 'decision' }>;

export function blockOf(row: z.infer<typeof RowSchema>): DecisionBlock {
  const details = Details.parse(JSON.parse(row.details))
    .filter((d) => !d.labelKey.startsWith(FLAG_PREFIX))
    .slice(0, 20)
    .map((d) => ({ label: d.labelKey.slice(0, 200), value: d.value.slice(0, 2_000) }));
  const options = Options.parse(JSON.parse(row.options)).map((answer) => ({
    id: answer,
    label: `pending.option.${answer}`,
    ...(answer === 'deny' || answer === 'stop' ? { tone: 'danger' as const } : {}),
    ...(answer === 'allow-once' || answer === 'continue' || answer === 'happened'
      ? { recommended: true }
      : {}),
  }));
  return {
    type: 'decision',
    id: row.id,
    expiresAt: row.expires_at === null ? null : toIso(row.expires_at),
    title: `pending.approval.${row.kind}`,
    ...(details.length > 0 ? { details } : {}),
    options,
  };
}

/**
 * The option the block shows as chosen once the approval is no longer pending: the answer, else
 * the real reason it closed (`expired`, `superseded`, `run_stopped`, `kill_switch`,
 * `agent_deleted`, `core_restart`), else its state.
 */
export function resolvedOf(row: z.infer<typeof RowSchema>): string | undefined {
  if (row.state === 'pending') return undefined;
  if (row.session_grant === 1) return 'allow-session';
  if (row.answer !== null) return row.answer;
  const reason = row.resolution_reason;
  return reason !== null && reason !== 'answered' ? reason : row.state;
}

export function createApprovalBlocks(k: Pick<Kernel, 'db' | 'logger'>) {
  let ui: ApprovalBlockUi | undefined;
  const select = k.db.conn.prepare(
    `select id, kind, run_id, session_id, expires_at, details, options, state, answer, session_grant,
       resolution_reason
       from approvals where id = ?`,
  );
  const locate = k.db.conn.prepare(
    `select message_id, payload from session_events
       where session_id = ? and type = 'message.block_closed'
         and json_extract(payload, '$.block.id') = ?
       order by seq desc limit 1`,
  );

  const read = (approvalId: string) => {
    const parsed = RowSchema.safeParse(select.get(approvalId));
    return parsed.success ? parsed.data : undefined;
  };

  function project(approvalId: string): void {
    const row = read(approvalId);
    if (!ui || !row?.run_id || row.state !== 'pending') return;
    const messageId = ui.messageOf(row.run_id);
    if (!messageId) return;
    ui.appendBlock(messageId, blockOf(row));
  }

  function resolve(approvalId: string): void {
    const row = read(approvalId);
    if (!ui || !row?.session_id) return;
    const resolved = resolvedOf(row);
    if (resolved === undefined) return;
    const found = Located.safeParse(locate.get(row.session_id, approvalId));
    if (!found.success) return;
    const at = BlockPayload.safeParse(JSON.parse(found.data.payload));
    if (!at.success) return;
    ui.updateBlock(found.data.message_id, at.data.index, {
      ...blockOf(row),
      resolvedOptionId: resolved,
    });
  }

  const later = (tx: WriteTx, fn: () => void) => {
    let committed = false;
    tx.afterCommit(() => (committed = true));
    k.db.whenIdle(() => {
      if (!committed) return;
      try {
        fn();
      } catch (error) {
        // The approval itself stands (card, inbox); only its transcript block is missing.
        k.logger.warn('approval block not projected', { error });
      }
    });
  };

  return {
    /** Set by the runner (N) once its driver exists. */
    attach(next: ApprovalBlockUi): void {
      ui = next;
    },
    /** Called with every approval session line (`ApprovalLog.append`). */
    onLine(
      event: { type: 'approval.requested' | 'approval.resolved'; approvalId: string },
      tx: WriteTx,
    ) {
      later(tx, () =>
        event.type === 'approval.requested' ? project(event.approvalId) : resolve(event.approvalId),
      );
    },
  };
}

export type ApprovalBlocks = ReturnType<typeof createApprovalBlocks>;
