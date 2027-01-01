import { TASK_STATUSES, type TaskStatus } from '@koda/contracts/entities/workflow';
import type { Db, WriteTx } from '../../db';
import { KodaError } from '../../kernel';

export interface StateRow {
  id: string;
  name: string | null;
  category: TaskStatus;
  hue: number | null;
  description: string | null;
  position: number;
}

type Conn = Pick<Db | WriteTx, 'conn'>;

export const isClosed = (status: TaskStatus): boolean =>
  status === 'done' || status === 'cancelled';

/** Every state in board order: by kind, then in the team's order. */
export function statesInOrder({ conn }: Conn): StateRow[] {
  const rows = conn
    .prepare(
      `select id, name, category, hue, description, position from workflow_states
       order by position, id`,
    )
    .all() as StateRow[];
  return TASK_STATUSES.flatMap((kind) => rows.filter((row) => row.category === kind));
}

export function requireState(db: Conn, id: string): StateRow {
  const state = statesInOrder(db).find((row) => row.id === id);
  if (!state) throw new KodaError('tasks.invalid_state');
  return state;
}

/** Where a task lands when only the kind is known. Every kind keeps at least one state. */
export function firstOf(db: Conn, kind: TaskStatus): StateRow {
  const state = statesInOrder(db).find((row) => row.category === kind);
  if (!state) throw new KodaError('tasks.invalid_state');
  return state;
}

/** The state a patch names by id or by kind; undefined when it names neither. */
export function namedState(
  db: Conn,
  input: { stateId?: string | undefined; status?: TaskStatus | undefined },
): StateRow | undefined {
  if (input.stateId !== undefined) return requireState(db, input.stateId);
  return input.status === undefined ? undefined : firstOf(db, input.status);
}
