import { TASK_LIMITS } from '@koda/contracts/entities/tasks';
import type { WriteTx } from '../../db';
import {
  firstOf,
  isClosed,
  statesInOrder,
  systemWriter,
  trackerLabels,
  type Move,
  type TaskChange,
  type TaskRow,
} from '../board';
import { canonicalMarkdown } from './adf-read';
import { announceConflict, announceResolved, endRow, type SyncCtx } from './context';
import { mergeComments } from './comments';
import { startOfDay } from './due';
import {
  agreedOf,
  descriptionOf,
  fieldHash,
  FIELDS,
  hashesOf,
  isClipped,
  labelsForm,
  timesOf,
  titleOf,
  valuesOf,
  type Agreed,
  type Times,
} from './fields';
import { isText, releaseHold } from './holds';
import type { LinkRow } from './links';
import { boardStateOf } from './mapping';
import type { OutboxRow } from './outbox';
import { isKeyRef, type IssueField, type UpstreamIssue } from './ports';

/** Applies one whole issue to its task (L17 §5.10.4, §5.10.6). It never makes an outbox row. */

export interface MergeInput {
  /** Null for a task that was imported alone. */
  link: LinkRow | null;
  task: TaskRow;
  issue: UpstreamIssue;
  /** The row that the tracker has just taken. */
  pushed?: OutboxRow | undefined;
}

interface Merge extends MergeInput {
  ctx: SyncCtx;
  tx: WriteTx;
  up: Record<IssueField, string>;
  names: string[];
  agreed: Agreed;
  times: Times;
  change: TaskChange;
  /** The labels both sides end with. */
  labels?: readonly string[];
}

export function mergeIssue(ctx: SyncCtx, tx: WriteTx, input: MergeInput): void {
  const { link, task, issue, pushed } = input;
  const known = task.external_updated_at ?? 0;
  if (issue.updatedAt < known) {
    // An answer from before the push says nothing about it.
    if (pushed) keepPushed(ctx, tx, task, pushed);
    return;
  }
  if (issue.gone) {
    markGone(ctx, tx, task, issue.updatedAt);
    return;
  }
  const names = trackerLabels(issue.labels);
  const merge: Merge = {
    ctx,
    tx,
    ...input,
    up: hashesOf(issue.ref.startsWith('jira:') ? 'jira' : 'linear', valuesOf(issue, trackerLabels)),
    names: [...new Set(names)],
    agreed: agreedOf(task.external_hashes),
    times: timesOf(task.external_field_times),
    change: {},
  };
  for (const field of FIELDS) mergeField(merge, field);
  finish(merge);
  mergeComments(ctx, tx, link, task.id, issue);
}

function mergeField(merge: Merge, field: IssueField): void {
  const { ctx, tx, task, up, agreed, pushed, link } = merge;
  let changed = up[field] !== agreed[field];
  if (pushed?.field === field) {
    endRow(ctx, tx, pushed, 'sent', 'replaced');
    releaseHold(ctx, tx, task, field);
    if (field === 'state' && pushed.value.shown !== undefined) agreed.placed = pushed.value.shown;
    // Text can come back in the tracker's own spelling. Any other value that differs is a change
    // somebody made right after the push.
    changed = field !== 'description' && up[field] !== pushed.value_hash;
    if (!changed) {
      agree(merge, field);
      rebase(merge, field);
      return;
    }
  }
  const row = link?.two_way ? ctx.outbox.waiting(task.id, field) : undefined;
  if (row) decide(merge, field, row, changed);
  else if (changed) {
    if (link?.two_way && agreed.unsent?.[field] !== undefined) return;
    if (isText(field)) keepOwn(merge, field);
    apply(merge, field, false);
  }
}

/** Both sides have the value now, or Koda knows what the other side has. */
function agree({ agreed, times, up, names, issue }: Merge, field: IssueField): void {
  agreed[field] = up[field];
  times[field] = issue.times[field] ?? issue.updatedAt;
  if (field === 'labels') agreed.names = names;
  if (field === 'description') agreed.clipped = isClipped(issue.description);
}

/** A change that waited behind the push starts from what the push made (§4.6). */
function rebase({ ctx, tx, task, up, names }: Merge, field: IssueField): void {
  const row = ctx.outbox.waiting(task.id, field);
  if (!row) return;
  ctx.outbox.change(tx, row.id, {
    base_hash: up[field],
    ...(field === 'labels' ? { value: { ...row.value, base: names } } : {}),
  });
}

const sameText = (row: OutboxRow, issue: UpstreamIssue) =>
  row.field === 'description' &&
  canonicalMarkdown(row.value.to) === canonicalMarkdown(issue.description);

/** What becomes of a value that waits, when the tracker's side is known (§4.6). */
function decide(merge: Merge, field: IssueField, row: OutboxRow, changed: boolean): void {
  const { ctx, tx, task, up, issue } = merge;
  if (row.value_hash === up[field] || (changed && sameText(row, issue))) {
    endRow(ctx, tx, row, 'sent', 'replaced');
    ctx.outbox.dropHold(tx, task.id, field);
    if (field === 'state' && row.value.shown !== undefined) merge.agreed.placed = row.value.shown;
    agree(merge, field);
    return;
  }
  if (!changed) return;
  const { base_hash: base } = row;
  if (base === up[field]) return;
  if (row.state === 'conflict') {
    ctx.outbox.change(tx, row.id, { base_hash: up[field] });
    apply(merge, field, true, true);
  } else if (field === 'labels') mergeLabels(merge, row);
  else if (isText(field)) {
    ctx.outbox.change(tx, row.id, {
      state: 'conflict',
      conflict_since: ctx.clock.now(),
      base_hash: up[field],
    });
    if (row.state === 'awaiting-user') announceResolved(ctx, tx, row, 'replaced');
    announceConflict(ctx, tx, row);
    logLoser(merge, row);
    apply(merge, field, true, true);
  } else if (issue.times[field] !== undefined && row.koda_at > issue.times[field]) {
    ctx.outbox.change(tx, row.id, { base_hash: up[field] });
    agree(merge, field);
  } else {
    endRow(ctx, tx, row, 'dropped', 'replaced');
    logLoser(merge, row);
    apply(merge, field, true);
  }
}

/** A text that was written here and that nobody sent stays in the history (§5.10.6, R4704). */
function keepOwn(merge: Merge, field: 'title' | 'description'): void {
  const { task, agreed, up, issue } = merge;
  // Of a longer text the board has a part, which nobody can compare.
  if (field === 'description' && agreed.clipped === true) return;
  const mine = fieldHash(issue.ref.startsWith('jira:') ? 'jira' : 'linear', field, task[field]);
  if (mine !== agreed[field] && mine !== up[field] && task[field].trim() !== '')
    logLoser(merge, { field, value: { to: task[field] } });
}

function logLoser({ ctx, tx, task }: Merge, { field, value }: Pick<OutboxRow, 'field' | 'value'>) {
  const text = (value.shown ?? value.to).slice(0, TASK_LIMITS.commentMax);
  const code = `::external:conflict:${field}`;
  ctx.board.writes.log(tx, task.id, { code, ...(text ? { text } : {}) }, systemWriter());
}

/** Added on either side is added, removed on either side is removed. */
function mergeLabels(merge: Merge, row: OutboxRow): void {
  const { ctx, tx, names, up, link } = merge;
  const mine = row.value.to.split(',').filter(Boolean);
  const base = row.value.base ?? [];
  const removed = new Set(base.filter((name) => !mine.includes(name)));
  const both = [...new Set([...names, ...mine.filter((name) => !base.includes(name))])].filter(
    (name) => !removed.has(name),
  );
  const to = labelsForm(both);
  merge.labels = both;
  agree(merge, 'labels');
  if (to === labelsForm(names)) endRow(ctx, tx, row, 'sent', 'replaced');
  else
    ctx.outbox.change(tx, row.id, {
      value: { ...row.value, to, base: names },
      value_hash: fieldHash(link?.source ?? 'linear', 'labels', to),
      base_hash: up.labels,
    });
}

/**
 * The tracker's value replaces the one of the task. `forced`: Koda changed the field too, so its
 * state is put back even when the new state there means the same as the old one.
 */
function apply(merge: Merge, field: IssueField, forced: boolean, keepHold = false): void {
  const { ctx, tx, task, issue, change, agreed, link } = merge;
  switch (field) {
    case 'title':
      change.title = titleOf(issue.title) || issue.key;
      break;
    case 'description':
      change.description = descriptionOf(issue.description);
      break;
    case 'priority':
      change.priority = issue.priority;
      break;
    case 'due':
      change.dueAt = issue.due === null ? null : startOfDay(issue.due, ctx.zone());
      break;
    case 'labels':
      merge.labels = merge.names;
      break;
    case 'assignee': {
      const agent = issue.assignee ? link?.assignee_map[issue.assignee.id] : undefined;
      const found = agent === undefined ? undefined : ctx.agents.get(agent);
      if (found && !found.archived) change.assignee = agent;
      break;
    }
    case 'state': {
      const states = statesInOrder(tx);
      const source = issue.ref.startsWith('jira:') ? 'jira' : 'linear';
      const id = boardStateOf(source, issue.state, link?.state_map, states);
      const state = states.find((candidate) => candidate.id === id);
      if (state && (forced || state.id !== agreed.placed) && state.id !== task.state_id)
        change.move = moveTo(ctx, task, state);
      if (state) agreed.placed = state.id;
    }
  }
  if (!keepHold) ctx.outbox.dropHold(tx, task.id, field);
  agree(merge, field);
}

function moveTo(ctx: SyncCtx, task: TaskRow, state: Move['state']): Move {
  const was = isClosed(task.status);
  const is = isClosed(state.category);
  const code = was === is ? 'updated' : is ? 'closed' : 'reopened';
  return {
    state,
    cause: 'external',
    code: `::external:${code}`,
    via: {
      trigger: 'external',
      // The hashes keep a change from being applied twice. The key only has to be free.
      dedupKey: `external:${ctx.ids.next('tev')}`,
      seq: 0,
    },
  };
}

function finish(merge: Merge): void {
  const { ctx, tx, task, issue, change, agreed, times, labels } = merge;
  const named = isKeyRef(task.external_ref ?? '') && !isKeyRef(issue.ref);
  if (labels) {
    const own = ctx.board.reads.external.ownLabels(task.id);
    const room = Math.max(0, TASK_LIMITS.labels - own.length);
    agreed.kept = [...new Set(labels)].filter((name) => !own.includes(name)).slice(0, room);
  }
  agreed.scope = issue.scopeId;
  const next: TaskChange = {
    ...change,
    upstream: {
      updatedAt: Math.max(issue.updatedAt, task.external_updated_at ?? 0),
      ...(labels ? { labels } : {}),
      columns: {
        // Imported over MCP, and the API knows its real name.
        ...(named && !ctx.board.reads.imported(task.source, issue.ref)
          ? { external_ref: issue.ref }
          : {}),
        external_key: issue.key,
        external_url: issue.url,
        external_state_id: issue.state.id,
        external_assignee: issue.assignee && JSON.stringify(issue.assignee),
        external_hashes: JSON.stringify(agreed),
        external_field_times: JSON.stringify(times),
      },
    },
  };
  ctx.board.writes.edit(tx, task.id, next, systemWriter());
}

/** The tracker took the row, and nothing newer was read back. */
export function keepPushed(ctx: SyncCtx, tx: WriteTx, task: TaskRow, row: OutboxRow): void {
  endRow(ctx, tx, row, 'sent', 'replaced');
  if (row.field === 'comment') return;
  releaseHold(ctx, tx, task, row.field);
  const agreed: Agreed = { ...agreedOf(task.external_hashes), [row.field]: row.value_hash };
  if (row.field === 'state' && row.value.shown !== undefined) agreed.placed = row.value.shown;
  if (row.field === 'labels') agreed.names = row.value.to.split(',').filter(Boolean);
  const waiting = ctx.outbox.waiting(task.id, row.field);
  if (waiting) ctx.outbox.change(tx, waiting.id, { base_hash: row.value_hash });
  ctx.board.writes.external.remember(tx, task.id, { external_hashes: JSON.stringify(agreed) });
}

/** Deleted or archived there. The task keeps its data (§5.10.4 step 5). */
export function markGone(ctx: SyncCtx, tx: WriteTx, task: TaskRow, at: number): void {
  // Should the issue come back, its state is new again.
  const { state: _state, placed: _placed, ...agreed } = agreedOf(task.external_hashes);
  ctx.board.writes.edit(
    tx,
    task.id,
    {
      upstream: {
        updatedAt: Math.max(at, task.external_updated_at ?? 0),
        columns: { external_hashes: JSON.stringify(agreed) },
      },
      ...(isClosed(task.status)
        ? {}
        : {
            move: {
              state: firstOf(tx, 'cancelled'),
              cause: 'external' as const,
              code: '::external:deleted',
              via: {
                trigger: 'external' as const,
                dedupKey: `external:${ctx.ids.next('tev')}`,
                seq: 0,
              },
            },
          }),
    },
    systemWriter(),
  );
}
