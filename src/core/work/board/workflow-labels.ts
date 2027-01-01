import { WORKFLOW_LIMITS, type TaskWorkflow } from '@koda/contracts/entities/workflow';
import type { WorkServices } from '@koda/contracts/rpc/connection-service';
import type { CommandResult, WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { applyChange } from './change';
import { notFound, writerOf, type BoardCtx } from './context';
import { requireLabel } from './labels';
import type { Writer } from './ports';
import { requireTask } from './rows';

type Commands = Required<
  Pick<NonNullable<WorkServices['workflow']>, 'addLabel' | 'updateLabel' | 'removeLabel'>
>;

function freeLabel(tx: WriteTx, name: string, exceptId = ''): string {
  const clean = requireLabel(name);
  const taken = tx.conn
    .prepare('select 1 from workflow_labels where name = ? and id <> ?')
    .get(clean, exceptId);
  if (taken) throw new KodaError('workflow.label_duplicate');
  return clean;
}

function nameOf(tx: WriteTx, id: string): string {
  const name = tx.conn.prepare('select name from workflow_labels where id = ?').pluck().get(id) as
    string | undefined;
  if (name === undefined) throw notFound('label');
  return name;
}

/** Edits the rows of every task that carries the label; each task then counts as edited. */
function onTasks(ctx: BoardCtx, tx: WriteTx, name: string, writer: Writer, edit: () => void) {
  const ids = tx.conn
    .prepare('select task_id from task_labels where name = ?')
    .pluck()
    .all(name) as string[];
  edit();
  for (const id of ids) applyChange(ctx, tx, requireTask(tx, id), { touched: 'parts' }, writer);
}

/** Renames a label on its tasks. One that already carries the new name keeps it once (§5.6). */
function renameOnTasks(ctx: BoardCtx, tx: WriteTx, from: string, to: string, writer: Writer) {
  onTasks(ctx, tx, from, writer, () => {
    tx.conn
      .prepare(
        `delete from task_labels where name = ?
           and task_id in (select task_id from task_labels where name = ?)`,
      )
      .run(from, to);
    tx.conn.prepare('update task_labels set name = ? where name = ?').run(to, from);
  });
}

/** `workflow.addLabel`, `updateLabel` and `removeLabel` (L17 §3.3, §5.6). */
export function labelCommands(
  ctx: BoardCtx,
  change: (fn: (tx: WriteTx) => void) => CommandResult<TaskWorkflow>,
): Commands {
  return {
    addLabel: (input) =>
      change((tx) => {
        const name = freeLabel(tx, input.name);
        const count = tx.conn.prepare('select count(*) from workflow_labels').pluck().get();
        if ((count as number) >= WORKFLOW_LIMITS.labels)
          throw new KodaError('workflow.label_limit');
        tx.conn
          .prepare(
            `insert into workflow_labels (id, name, hue, description, group_name)
             values (?, ?, ?, ?, ?)`,
          )
          .run(
            ctx.ids.next('lbl'),
            name,
            input.hue,
            input.description || null,
            input.group || null,
          );
      }),
    updateLabel: (input, caller) =>
      change((tx) => {
        const old = nameOf(tx, input.id);
        const name = freeLabel(tx, input.name, input.id);
        tx.conn
          .prepare('update workflow_labels set name = ?, hue = ? where id = ?')
          .run(name, input.hue, input.id);
        if (input.description !== undefined)
          tx.conn
            .prepare('update workflow_labels set description = ? where id = ?')
            .run(input.description || null, input.id);
        if (input.group !== undefined)
          tx.conn
            .prepare('update workflow_labels set group_name = ? where id = ?')
            .run(input.group || null, input.id);
        if (name !== old) renameOnTasks(ctx, tx, old, name, writerOf(caller.principal));
      }),
    removeLabel: ({ id }, caller) =>
      change((tx) => {
        const name = nameOf(tx, id);
        onTasks(ctx, tx, name, writerOf(caller.principal), () =>
          tx.conn.prepare('delete from task_labels where name = ?').run(name),
        );
        tx.conn.prepare('delete from workflow_labels where id = ?').run(id);
      }),
  };
}
