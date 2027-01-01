import type { Task, TaskEvent, TaskLinkSuggestion } from '@koda/contracts/entities/tasks';
import type { TaskPush, TaskSourceLink } from '@koda/contracts/entities/task-sync';
import type { TaskWorkflow, WorkflowState } from '@koda/contracts/entities/workflow';
import { KINDS } from './kinds';
import { fail, type MockKernel } from '../kernel';

export interface StoredEvent extends TaskEvent {
  /** The state the task left; only moves have it. */
  from?: string;
  undone?: boolean;
  /** The run whose start already moved the task. */
  dedup?: string;
}

/** One task of the mock Core with what only the Core keeps about it. */
export interface TaskRow {
  task: Task;
  /** Newest first. */
  history: StoredEvent[];
  suggestions: TaskLinkSuggestion[];
  pushes: TaskPush[];
  preWait: string | null;
  /** The lead was asked who should do it. */
  routing: boolean;
  closedAt: number | null;
  /** The conversation of the task with each agent that worked on it. */
  chats: Map<string, string>;
  /** The run behind `development.run`; null for a run the fixtures only tell about. */
  runId: string | null;
  /** `<repo id>#<number>` of an imported forge issue. */
  issue?: string;
}

const EVENTS_IN_DETAIL = 50;
const UNDO_MS = 10 * 60_000;

/** Board, history and workflow of one mock Core. The array order is the order inside each state. */
export class MockWork {
  rows: TaskRow[] = [];
  workflow: TaskWorkflow = { states: [], labels: [], rules: [] };
  links: TaskSourceLink[] = [];
  private last = 0;

  constructor(readonly kernel: MockKernel) {}

  find(id: string): TaskRow | undefined {
    return this.rows.find((row) => row.task.id === id);
  }

  row(id: string): TaskRow {
    return this.find(id) ?? fail('tasks.not_found', id);
  }

  states(): WorkflowState[] {
    return KINDS.flatMap((kind) => this.workflow.states.filter((state) => state.category === kind));
  }

  state(id: string): WorkflowState {
    return this.workflow.states.find((state) => state.id === id) ?? fail('tasks.invalid_state', id);
  }

  firstOf(kind: WorkflowState['category']): WorkflowState {
    return this.states().find((state) => state.category === kind) ?? fail('tasks.invalid_state');
  }

  nextKey(): Task['key'] {
    this.last = Math.max(this.last, ...this.rows.map((row) => Number(row.task.key.slice(5)))) + 1;
    return `KODA-${this.last}`;
  }

  /** Puts the row at `place` of its state: undefined first, null last, an id before that task. */
  place(row: TaskRow, place: string | null | undefined): void {
    const rest = this.rows.filter((other) => other !== row);
    const inState = (other: TaskRow | undefined) => other?.task.stateId === row.task.stateId;
    let at = place === undefined ? rest.findIndex(inState) : -1;
    if (typeof place === 'string') {
      at = rest.findIndex((other) => other.task.id === place && inState(other));
    }
    if (at < 0) at = rest.findLastIndex(inState) + 1 || rest.length;
    this.rows = [...rest.slice(0, at), row, ...rest.slice(at)];
  }

  log(row: TaskRow, event: Omit<StoredEvent, 'id' | 'at' | 'text'> & { text?: string }) {
    const stored: StoredEvent = {
      id: this.kernel.newId('tev'),
      at: this.kernel.iso(),
      text: '',
      ...event,
    };
    row.history.unshift(stored);
    return stored;
  }

  /** The one move `tasks.undoTransition` accepts (L17 §5.7). */
  undoable(row: TaskRow): StoredEvent | undefined {
    const move = row.history.find((event) => event.from !== undefined && !event.undone);
    if (!move?.via || this.kernel.now() - Date.parse(move.at) > UNDO_MS) return undefined;
    return move.code === `::status:${row.task.stateId}` ? move : undefined;
  }

  events(row: TaskRow): TaskEvent[] {
    const undoable = this.undoable(row);
    return row.history
      .filter((event) => !event.undone)
      .map(({ from: _from, undone: _undone, dedup: _dedup, ...event }) => ({
        ...event,
        ...(event.id === undoable?.id ? { undoable: true } : {}),
      }));
  }

  /** `tasks.get`, and the answer of every command. */
  detail(row: TaskRow): Task {
    return {
      ...row.task,
      events: this.events(row).slice(0, EVENTS_IN_DETAIL),
      ...(row.suggestions.length ? { linkSuggestions: row.suggestions } : {}),
      ...(row.pushes.length ? { pushes: row.pushes } : {}),
    };
  }

  changed(row: TaskRow): number {
    return this.kernel.change('tasks', row.task.id);
  }

  changedWorkflow(): number {
    return this.kernel.change('workflow', null, 'invalidate');
  }
}
