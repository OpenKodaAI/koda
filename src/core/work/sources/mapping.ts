import type { TaskPriority } from '@koda/contracts/entities/tasks';
import type { TaskStateMap } from '@koda/contracts/entities/task-sync';
import type { TaskStatus } from '@koda/contracts/entities/workflow';
import type { LinkedSource, UpstreamState } from './ports';

/** How the values of a tracker and of the board stand for each other (L17 §5.10.3). */

/** A state of the board, in board order. */
export interface BoardState {
  id: string;
  category: TaskStatus;
}

const REVIEW = /review/i;
const GIVEN_UP = /^(won.?t (do|fix)|duplicate|cancell?ed|declined|cannot reproduce)$/i;

const LINEAR: Readonly<Record<string, TaskStatus>> = {
  triage: 'backlog',
  backlog: 'backlog',
  unstarted: 'planned',
  started: 'in-progress',
  completed: 'done',
  canceled: 'cancelled',
  duplicate: 'cancelled',
};
const JIRA: Readonly<Record<string, TaskStatus>> = {
  new: 'planned',
  indeterminate: 'in-progress',
  done: 'done',
};

/** The kind of a state by its type, or undefined for a type nobody knows yet. */
export function kindOf(source: LinkedSource, state: UpstreamState): TaskStatus | undefined {
  const kind = (source === 'linear' ? LINEAR : JIRA)[state.type];
  if (kind === 'in-progress' && REVIEW.test(state.name)) return 'in-review';
  if (source === 'jira' && kind === 'planned' && /^backlog$/i.test(state.name)) return 'backlog';
  if (source === 'jira' && kind === 'done' && GIVEN_UP.test(state.name)) return 'cancelled';
  return kind;
}

const firstOf = (states: readonly BoardState[], kind: TaskStatus) =>
  states.find((state) => state.category === kind)?.id;

export function defaultStateMap(
  source: LinkedSource,
  upstream: readonly UpstreamState[],
  board: readonly BoardState[],
): TaskStateMap {
  const known = upstream.map((state) => ({ id: state.id, kind: kindOf(source, state) }));
  return {
    in: Object.fromEntries(
      known.flatMap(({ id, kind }) => {
        const state = kind && firstOf(board, kind);
        return state === undefined ? [] : [[id, state]];
      }),
    ) as TaskStateMap['in'],
    out: Object.fromEntries(
      board.map(({ id, category }) => [
        id,
        // Koda waits for its own user there, which says nothing to the others.
        category === 'needs-you'
          ? null
          : (known.find(({ kind }) => kind === category)?.id ?? outsideKind(category, known)),
      ]),
    ),
  };
}

/**
 * The map of a link whose tools named only the states they had seen, and Linear's by name. What it
 * says is kept under the ids, and the rest is filled in as for a new link.
 */
export function completeStateMap(
  source: LinkedSource,
  map: TaskStateMap,
  upstream: readonly UpstreamState[],
  board: readonly BoardState[],
): TaskStateMap {
  const idOf = (key: string) =>
    upstream.find(({ id }) => id === key)?.id ?? upstream.find(({ name }) => name === key)?.id;
  const full = defaultStateMap(source, upstream, board);
  const kept = Object.entries(map.in).flatMap(([key, state]) => {
    const id = idOf(key);
    return id === undefined ? [] : [[id, state] as const];
  });
  const out = Object.entries(map.out).flatMap(([state, key]) => {
    const id = key == null ? undefined : idOf(key);
    return id === undefined ? [] : [[state, id] as const];
  });
  return {
    in: { ...full.in, ...Object.fromEntries(kept) },
    out: { ...full.out, ...Object.fromEntries(out) },
  };
}

/** A tracker without a review or a backlog state takes the nearest one it has. */
function outsideKind(
  category: TaskStatus,
  known: readonly { id: string; kind: TaskStatus | undefined }[],
): string | null {
  const near = category === 'in-review' ? 'in-progress' : category === 'backlog' ? 'planned' : null;
  return known.find(({ kind }) => kind === near)?.id ?? null;
}

/** Where an issue stands on the board. Undefined when neither the map nor its type says so. */
export function boardStateOf(
  source: LinkedSource,
  state: UpstreamState,
  map: TaskStateMap | undefined,
  board: readonly BoardState[],
): string | undefined {
  const mapped = map?.in[state.id];
  const known = board.find(({ id }) => id === mapped);
  const kind = known?.category ?? kindOf(source, state);
  if (kind === 'done' && state.resolution !== undefined && GIVEN_UP.test(state.resolution))
    return firstOf(board, 'cancelled');
  return known?.id ?? (kind && firstOf(board, kind));
}

const LINEAR_PRIORITY: readonly TaskPriority[] = ['none', 'urgent', 'high', 'medium', 'low'];
export const linearPriority = (value: number | null | undefined): TaskPriority =>
  LINEAR_PRIORITY[value ?? 0] ?? 'none';
export const toLinearPriority = (value: TaskPriority): number => LINEAR_PRIORITY.indexOf(value);

const JIRA_PRIORITY: Readonly<Record<string, TaskPriority>> = {
  highest: 'urgent',
  high: 'high',
  medium: 'medium',
  low: 'low',
  lowest: 'low',
};
export const jiraPriority = (name: string | null | undefined): TaskPriority =>
  JIRA_PRIORITY[(name ?? '').toLowerCase()] ?? 'none';
/** Null clears it. */
export const toJiraPriority = (value: TaskPriority): string | null =>
  value === 'none'
    ? null
    : value === 'urgent'
      ? 'Highest'
      : `${value.slice(0, 1).toUpperCase()}${value.slice(1)}`;
