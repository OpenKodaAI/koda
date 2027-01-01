import type {
  Task,
  TaskLabel,
  TaskStatus,
  TaskWorkflow,
  WorkflowRule,
  WorkflowState,
  WorkflowTrigger,
} from '@/domain';

/** Kinds of state in board order. A team can add states to every kind except `needs-you`. */
export const categories: TaskStatus[] = [
  'backlog',
  'needs-you',
  'planned',
  'in-progress',
  'in-review',
  'done',
  'cancelled',
];

/** `needs-you` is set by agents, not by the team, so it has exactly one state. */
export const editableCategories: TaskStatus[] = categories.filter((c) => c !== 'needs-you');

export const closedCategories: ReadonlySet<TaskStatus> = new Set(['done', 'cancelled']);

/** Hues offered when picking a colour for a state or a label; `null` is the neutral grey. */
export const palette: (number | null)[] = [null, 25, 55, 85, 155, 190, 245, 275, 300, 350];

/** Triggers by where they come from, in the order they usually happen. */
export const triggerGroups: { source: 'agent' | 'git'; triggers: WorkflowTrigger[] }[] = [
  {
    source: 'agent',
    triggers: ['agent-started', 'agent-question', 'agent-finished', 'agent-failed'],
  },
  {
    source: 'git',
    triggers: [
      'branch-created',
      'pr-draft',
      'pr-opened',
      'review-requested',
      'changes-requested',
      'pr-approved',
      'checks-failed',
      'pr-merged',
      'pr-closed',
    ],
  },
];

/** States sorted by kind, keeping the team's order inside each kind. */
export function orderedStates(states: WorkflowState[]): WorkflowState[] {
  return categories.flatMap((category) => states.filter((state) => state.category === category));
}

export function statesIn(states: WorkflowState[], category: TaskStatus): WorkflowState[] {
  return states.filter((state) => state.category === category);
}

/** First state of a kind: where a task lands when only its kind is known. */
export function defaultState(states: WorkflowState[], category: TaskStatus): WorkflowState {
  const state = states.find((candidate) => candidate.category === category) ?? states[0];
  if (!state) throw new Error('A workflow needs at least one state');
  return state;
}

/** The state a task is in, tolerating tasks that only carry a kind or point at a removed state. */
export function stateOf(
  task: Pick<Task, 'status' | 'stateId'>,
  states: WorkflowState[],
): WorkflowState {
  return states.find((state) => state.id === task.stateId) ?? defaultState(states, task.status);
}

/** A state can go when its kind keeps another one (every kind needs a state to land in). */
export function canRemoveState(states: WorkflowState[], id: string): boolean {
  const state = states.find((candidate) => candidate.id === id);
  if (!state || state.category === 'needs-you') return false;
  return statesIn(states, state.category).length > 1;
}

/** Trimmed name, or `null` when it is empty or another state already uses it. */
export function validStateName(
  states: WorkflowState[],
  name: string,
  displayName: (state: WorkflowState) => string,
  exceptId?: string,
): string | null {
  const clean = name.trim().replace(/\s+/g, ' ');
  if (!clean) return null;
  const taken = states.some(
    (state) => state.id !== exceptId && displayName(state).toLowerCase() === clean.toLowerCase(),
  );
  return taken ? null : clean;
}

/** Labels are lowercase, dash-separated words so they read the same everywhere. */
export function normalizeLabel(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}_-]/gu, '');
}

export function findLabel(labels: TaskLabel[], name: string): TaskLabel | undefined {
  return labels.find((label) => label.name === name);
}

/** Labels grouped for menus: ungrouped first, then each group by name. */
export function groupLabels(labels: TaskLabel[]): { group: string | null; labels: TaskLabel[] }[] {
  const byName = (a: TaskLabel, b: TaskLabel) => a.name.localeCompare(b.name);
  const loose = labels.filter((label) => !label.group).sort(byName);
  const groups = [...new Set(labels.flatMap((label) => (label.group ? [label.group] : [])))].sort();
  return [
    ...(loose.length ? [{ group: null, labels: loose }] : []),
    ...groups.map((group) => ({
      group,
      labels: labels.filter((label) => label.group === group).sort(byName),
    })),
  ];
}

/** The state a trigger moves a task to, or `null` when its rule is off or would change nothing. */
export function ruleTarget(
  workflow: Pick<TaskWorkflow, 'states' | 'rules'>,
  trigger: WorkflowTrigger,
  task: Pick<Task, 'status' | 'stateId'>,
): WorkflowState | null {
  const rule: WorkflowRule | undefined = workflow.rules.find((r) => r.trigger === trigger);
  const target = workflow.states.find((state) => state.id === rule?.stateId);
  if (!target || target.id === stateOf(task, workflow.states).id) return null;
  return target;
}
