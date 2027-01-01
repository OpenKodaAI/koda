import type { TaskPriority } from '@koda/contracts/entities/tasks';
import type { WriteTx } from '../../db';
import { KodaError, toIso } from '../../kernel';
import { announce, feedTask, publish } from './announce';
import { isUser, type BoardCtx } from './context';
import { statusCode, writeEvent, type NewEvent } from './history';
import { trackerLabels, writeLabels } from './labels';
import { rankAt, standsAt, type Place } from './place';
import type { MoveCause, SyncedField, Writer } from './ports';
import { provenanceAfter, type ProvenanceWrite } from './provenance';
import { requireTask, type TaskRow } from './rows';
import { isClosed, type StateRow } from './states';

export interface TaskChange {
  title?: string | undefined;
  description?: string | undefined;
  priority?: TaskPriority | undefined;
  dueAt?: number | null | undefined;
  repoId?: string | undefined;
  labels?: readonly string[] | undefined;
  waitingReason?: string | null | undefined;
  /** Null takes the agent off. */
  assignee?: string | null | undefined;
  /** The user asked the lead to decide: nobody is assigned until it answers. */
  lead?: boolean;
  move?: Move | undefined;
  /** The tracker's values: it replaces them one way, and they never loosen anything (§5.10.3). */
  upstream?: { updatedAt: number; labels?: readonly string[]; columns?: SyncColumns };
  /** The question to the lead is over. */
  routingPrincipal?: null;
  /** Rows of the task were written beside it (subtasks, links); `text` when an agent wrote words. */
  touched?: 'text' | 'parts';
}

export interface Move {
  state: StateRow;
  place?: Place;
  cause: MoveCause;
  via?: NonNullable<NewEvent['via']>;
  /** The history entry when it is not a plain `::status:` (§5.7). */
  code?: string;
}

/** What the sync keeps about a task. The board stores it and reads none of it. */
export interface SyncColumns {
  external_ref?: string;
  external_key?: string;
  external_url?: string;
  external_link_id?: string | null;
  external_account_id?: string | null;
  external_state_id?: string;
  external_assignee?: string | null;
  external_hashes?: string;
  external_field_times?: string;
}

type Sets = Partial<Record<keyof TaskRow, string | number | null>>;

/** The columns a move writes; the state and its kind always go in one statement (L17 §2.1). */
function moveColumns(ctx: BoardCtx, tx: WriteTx, row: TaskRow, move: Move): Sets {
  const { state } = move;
  const rank = rankAt(tx, state.id, row.id, move.place);
  if (state.id === row.state_id) return { rank };
  const closed = isClosed(state.category);
  const waits = state.category === 'needs-you';
  return {
    rank,
    state_id: state.id,
    status: state.category,
    closed_at: closed ? (row.closed_at ?? ctx.clock.now()) : null,
    pre_wait_state_id: waits ? row.state_id : null,
    waiting_reason: null,
  };
}

/** Whether a move does anything: a drop on the task's own place does not. */
function moves(tx: WriteTx, row: TaskRow, move: Move): boolean {
  if (move.state.id !== row.state_id) return true;
  if (move.place === undefined || move.place === row.id) return false;
  return !standsAt(tx, row.state_id, row.id, move.place);
}

/**
 * Applies one change to a task: a single row write, its history, the domain events, one feed row
 * and the hook that may start a run, all in `tx`. Answers the row afterwards; the same row when
 * nothing changed.
 */
export function applyChange(
  ctx: BoardCtx,
  tx: WriteTx,
  row: TaskRow,
  change: TaskChange,
  writer: Writer,
): TaskRow {
  const sets: Sets = {};
  const history: NewEvent[] = [];
  let edited = change.touched !== undefined;
  let text = change.touched === 'text';
  let instruction = false;
  const { upstream } = change;

  if (change.title !== undefined && change.title !== row.title) {
    sets.title = change.title;
    history.push({ code: '::title' });
    instruction = edited = true;
  }
  if (change.description !== undefined && change.description !== row.description) {
    sets.description = change.description;
    instruction = edited = true;
  }
  if (change.priority !== undefined && change.priority !== row.priority) {
    sets.priority = change.priority;
    history.push({ code: `::priority:${change.priority}` });
    edited = true;
  }
  if (change.dueAt !== undefined && change.dueAt !== row.due_at) {
    sets.due_at = change.dueAt;
    history.push({ code: `::due:${change.dueAt === null ? '' : toIso(change.dueAt)}` });
    edited = true;
  }
  if (change.repoId !== undefined && change.repoId !== row.repo_id) {
    sets.repo_id = change.repoId;
    edited = true;
  }
  const codes = upstream
    ? upstream.labels
      ? writeLabels(tx, row.id, trackerLabels(upstream.labels), 'upstream')
      : []
    : change.labels
      ? writeLabels(tx, row.id, change.labels)
      : [];
  if (codes.length > 0) {
    history.push(...codes.map((code) => ({ code })));
    text = edited = true;
  }
  if (upstream) {
    if (edited) history.splice(0, history.length, { code: '::external:updated' });
    if (upstream.updatedAt !== row.external_updated_at)
      sets.external_updated_at = upstream.updatedAt;
    for (const [name, value] of Object.entries(upstream.columns ?? {}))
      if (value !== row[name as keyof SyncColumns]) sets[name as keyof SyncColumns] = value;
  }
  const move = change.move && moves(tx, row, change.move) ? change.move : undefined;
  const moved = move !== undefined && move.state.id !== row.state_id;
  if (move) Object.assign(sets, moveColumns(ctx, tx, row, move));
  if (moved && move.cause !== 'undo')
    history.push({
      code: move.code ?? statusCode(move.state.id),
      fromStateId: row.state_id,
      ...(move.via ? { via: move.via } : {}),
    });
  const reason = change.waitingReason;
  if (reason !== undefined && reason !== (moved ? null : row.waiting_reason)) {
    sets.waiting_reason = reason;
    text = edited = true;
  }
  const from = row.assignee_agent_id;
  const to = change.lead ? null : change.assignee;
  const assigned = to !== undefined && to !== from;
  if (assigned) {
    sets.assignee_agent_id = to;
    history.push({ code: `::assigned:${to ?? ''}` });
  }

  // A person who names an agent or nobody ends the question to the lead, also when nobody was
  // assigned before and nobody is now (§4.3).
  const answered = to !== undefined && row.routing_principal !== null && isUser(writer);
  if (change.lead) sets.routing_principal = writer.principal;
  else if (answered || (change.routingPrincipal === null && row.routing_principal !== null))
    sets.routing_principal = null;
  const assignment =
    assigned || change.lead || answered
      ? { assignment: { from, to: to ?? null, lead: change.lead ?? false } }
      : {};

  if (!edited && !moved && !assigned && !change.lead) {
    if (Object.keys(sets).length === 0) return row;
    // Nothing a client compares with `expectedVersion` changed: only the order, for one.
    writeRow(tx, row.id, sets);
    feedTask(ctx, tx, row.id);
    const next = requireTask(tx, row.id);
    announce(ctx, tx, next, writer, { ...assignment, start: false });
    return next;
  }
  const write: ProvenanceWrite = upstream
    ? { kind: 'sync' }
    : instruction || assigned
      ? { kind: 'instruction', taskId: row.id, onlyAssignee: !instruction && !text }
      : { kind: 'text' };
  if (instruction || assigned || text) Object.assign(sets, provenanceAfter(row, writer, write));
  sets.version = row.version + 1;
  sets.updated_at = ctx.clock.now();
  writeRow(tx, row.id, sets);
  const next = requireTask(tx, row.id);
  if (!upstream && change.move?.cause !== 'external') {
    const fields: SyncedField[] = [];
    if (sets.title !== undefined) fields.push('title');
    if (sets.description !== undefined) fields.push('description');
    if (sets.priority !== undefined) fields.push('priority');
    if ('due_at' in sets) fields.push('due');
    if (codes.length > 0) fields.push('labels');
    if (moved) fields.push('state');
    if (assigned) fields.push('assignee');
    if (fields.length > 0) ctx.syncHooks?.edited({ task: next, fields, by: writer }, tx);
  }
  for (const event of history) writeEvent(ctx, tx, row.id, writer, event);
  feedTask(ctx, tx, row.id);
  if (edited) publish(ctx, tx, 'task.updated', writer, { taskId: next.id });
  announce(ctx, tx, next, writer, {
    ...assignment,
    ...(moved
      ? {
          move: {
            from: row.state_id,
            to: move.state.id,
            cause: move.cause,
            ...(move.via ? { via: move.via.trigger } : {}),
          },
        }
      : {}),
    start: false,
  });
  return next;
}

export function writeRow(tx: WriteTx, taskId: string, sets: Sets): void {
  const columns = Object.keys(sets);
  if (columns.length === 0) throw new KodaError('core.internal', { detail: 'empty task write' });
  tx.conn
    .prepare(`update tasks set ${columns.map((name) => `${name} = ?`).join(', ')} where id = ?`)
    .run(...Object.values(sets), taskId);
}
