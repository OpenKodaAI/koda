import {
  WORKFLOW_LIMITS,
  WORKFLOW_TRIGGERS,
  type TaskLabel,
  type TaskWorkflow,
  type WorkflowRule,
} from '@koda/contracts/entities/workflow';
import type { WorkServices } from '@koda/contracts/rpc/connection-service';
import type { Db, WriteTx } from '../../db';
import { KodaError } from '../../kernel';
import { applyChange } from './change';
import { command, writerOf, type BoardCtx } from './context';
import type { Writer } from './ports';
import { requireTask } from './rows';
import { cleanName, nameTaken } from './state-names';
import { requireState, statesInOrder, type StateRow } from './states';
import { labelCommands } from './workflow-labels';

export function readWorkflow(db: Pick<Db | WriteTx, 'conn'>): TaskWorkflow {
  const rules = new Map(
    db.conn.prepare('select trigger, state_id from workflow_rules').raw().all() as [
      WorkflowRule['trigger'],
      WorkflowRule['stateId'],
    ][],
  );
  const labels = db.conn
    .prepare('select id, name, hue, description, group_name from workflow_labels order by name')
    .all() as (Pick<TaskLabel, 'id' | 'name' | 'hue'> & {
    description: string | null;
    group_name: string | null;
  })[];
  return {
    states: statesInOrder(db).map((row) => ({
      id: row.id as TaskWorkflow['states'][number]['id'],
      ...(row.name === null ? {} : { name: row.name }),
      category: row.category,
      hue: row.hue,
      ...(row.description === null ? {} : { description: row.description }),
    })),
    labels: labels.map(({ description, group_name, ...label }) => ({
      ...label,
      ...(description === null ? {} : { description }),
      ...(group_name === null ? {} : { group: group_name }),
    })),
    rules: WORKFLOW_TRIGGERS.map((trigger) => ({ trigger, stateId: rules.get(trigger) ?? null })),
  };
}

export function feedWorkflow(ctx: BoardCtx, tx: WriteTx): void {
  ctx.feed.append(tx, [{ topic: 'workflow', entityId: null, op: 'invalidate' }]);
}

/** `needs-you` is set by agents, so the team cannot change it (§5.6). */
function editable(state: StateRow): StateRow {
  if (state.category === 'needs-you') throw new KodaError('workflow.state_reserved');
  return state;
}

function freeName(tx: WriteTx, name: string, exceptId?: string): string {
  const clean = cleanName(name);
  if (nameTaken(statesInOrder(tx), clean, exceptId)) throw new KodaError('workflow.duplicate_name');
  return clean;
}

function reposition(tx: WriteTx, ids: readonly string[]): void {
  const update = tx.conn.prepare('update workflow_states set position = ? where id = ?');
  ids.forEach((id, at) => update.run(at, id));
}

/** Moves the tasks of a state, switches its rules off and deletes it, all or nothing (§5.6). */
function removeState(
  ctx: BoardCtx,
  tx: WriteTx,
  input: { id: string; moveToId: string },
  writer: Writer,
): void {
  const state = editable(requireState(tx, input.id));
  const kind = statesInOrder(tx).filter((row) => row.category === state.category);
  if (kind.length === 1) throw new KodaError('workflow.last_state_of_kind');
  const target = requireState(tx, input.moveToId);
  if (target.id === state.id) throw new KodaError('tasks.invalid_state');
  if (target.category !== state.category) throw new KodaError('workflow.cross_category');
  const tasks = tx.conn
    .prepare('select id from tasks where state_id = ? order by rank, id')
    .pluck()
    .all(state.id) as string[];
  for (const id of tasks) {
    const move = { state: target, place: null, cause: 'state-removed' as const };
    applyChange(ctx, tx, requireTask(tx, id), { move }, writer);
  }
  // A task that waits goes back to the state that took the place of the one it left.
  tx.conn
    .prepare('update tasks set pre_wait_state_id = ? where pre_wait_state_id = ?')
    .run(target.id, state.id);
  tx.conn.prepare('update workflow_rules set state_id = null where state_id = ?').run(state.id);
  tx.conn.prepare('delete from workflow_states where id = ?').run(state.id);
}

/** `workflow.*` (L17 §3.1, §3.3). Every command answers the whole workflow. */
export function workflowServices(ctx: BoardCtx): NonNullable<WorkServices['workflow']> {
  const change = (fn: (tx: WriteTx) => void) =>
    command(ctx, (tx) => {
      fn(tx);
      feedWorkflow(ctx, tx);
      return readWorkflow(tx);
    });
  return {
    get: () => readWorkflow(ctx.db),
    addState: (input) =>
      change((tx) => {
        if (input.category === 'needs-you') throw new KodaError('workflow.state_reserved');
        const states = statesInOrder(tx);
        const kind = states.filter((state) => state.category === input.category);
        if (states.length >= WORKFLOW_LIMITS.states || kind.length >= WORKFLOW_LIMITS.statesPerKind)
          throw new KodaError('workflow.state_limit');
        tx.conn
          .prepare(
            `insert into workflow_states (id, name, category, hue, description, position)
             values (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            ctx.ids.next('wfs'),
            freeName(tx, input.name),
            input.category,
            input.hue,
            input.description || null,
            (kind.at(-1)?.position ?? -1) + 1,
          );
      }),
    updateState: (input) =>
      change((tx) => {
        const state = editable(requireState(tx, input.id));
        tx.conn
          .prepare('update workflow_states set name = ?, hue = ?, description = ? where id = ?')
          .run(
            input.name === undefined ? state.name : freeName(tx, input.name, state.id),
            input.hue === undefined ? state.hue : input.hue,
            input.description === undefined ? state.description : input.description || null,
            state.id,
          );
      }),
    reorderState: (input) =>
      change((tx) => {
        const state = editable(requireState(tx, input.id));
        const before = input.beforeId === null ? undefined : requireState(tx, input.beforeId);
        if (before && before.category !== state.category)
          throw new KodaError('workflow.cross_category');
        if (before?.id === state.id) return;
        const ids = statesInOrder(tx)
          .filter((row) => row.category === state.category && row.id !== state.id)
          .map((row) => row.id);
        ids.splice(before ? ids.indexOf(before.id) : ids.length, 0, state.id);
        reposition(tx, ids);
      }),
    removeState: (input, caller) =>
      change((tx) => removeState(ctx, tx, input, writerOf(caller.principal))),
    setRule: ({ trigger, stateId }) =>
      change((tx) => {
        if (stateId !== null) requireState(tx, stateId);
        const done = tx.conn
          .prepare('update workflow_rules set state_id = ? where trigger = ?')
          .run(stateId, trigger);
        if (done.changes === 0) throw new KodaError('workflow.unknown_trigger');
      }),
    ...labelCommands(ctx, change),
  };
}
