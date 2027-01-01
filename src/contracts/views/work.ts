import type { ID, ISODate } from './common';
import type { AutomationSettings, RoutineTrigger } from './agent';

/**
 * The kind of a workflow state. Every state a team defines belongs to one kind, so the rest of the
 * app (agent home, status bar, search) can reason about a task without knowing the team's names.
 */
export type TaskStatus =
  'backlog' | 'needs-you' | 'planned' | 'in-progress' | 'in-review' | 'done' | 'cancelled';

/** One state of the team's workflow, e.g. "In review" or a custom "Staging". */
export interface WorkflowState {
  id: ID;
  /** Set once someone names or renames the state; built-in states fall back to a translated name. */
  name?: string;
  category: TaskStatus;
  /** OKLCH hue in degrees; `null` draws the state in the neutral grey. */
  hue: number | null;
  description?: string;
}

/** A label tasks can carry. Tasks reference labels by name. */
export interface TaskLabel {
  id: ID;
  name: string;
  /** OKLCH hue in degrees. */
  hue: number;
  description?: string;
  /** Optional group, shown as "group / name" (e.g. "type / bug"). */
  group?: string;
}

/** Something that happens to the work behind a task and can move the task by itself. */
export type WorkflowTrigger =
  | 'agent-started'
  | 'agent-question'
  | 'agent-finished'
  | 'agent-failed'
  | 'branch-created'
  | 'pr-draft'
  | 'pr-opened'
  | 'review-requested'
  | 'changes-requested'
  | 'pr-approved'
  | 'checks-failed'
  | 'pr-merged'
  | 'pr-closed';

/** "When <trigger> happens, move the task to <state>". `stateId: null` leaves the task alone. */
export interface WorkflowRule {
  trigger: WorkflowTrigger;
  stateId: ID | null;
}

export interface TaskWorkflow {
  /** In board order. States of one category sit together. */
  states: WorkflowState[];
  labels: TaskLabel[];
  /** One entry per trigger. */
  rules: WorkflowRule[];
}

export type PullStage =
  'draft' | 'open' | 'review-requested' | 'changes-requested' | 'approved' | 'merged' | 'closed';

/** Where the implementation of a task stands: its branch, pull request and the agent's run. */
export interface TaskDevelopment {
  /** `null` amounts are not known yet. */
  branch?: { repo: string; name: string; commits: number | null };
  pull?: {
    repo: string;
    number: number;
    title: string;
    stage: PullStage;
    checks: 'passing' | 'failing' | 'running' | 'none';
    additions: number | null;
    deletions: number | null;
    href: string;
    reviewerAgentId?: ID;
  };
  run?: {
    agentId: ID;
    state: 'working' | 'waiting' | 'finished' | 'failed' | 'stopped';
    /** What a `waiting` run waits for: only `answer` needs the person. */
    waiting?: 'answer' | 'queued' | 'held' | 'paused' | 'interrupted';
    /** What the agent is doing or last did, one line. */
    summary: string;
    at: ISODate;
    href?: string;
  };
}

export type TaskPriority = 'urgent' | 'high' | 'medium' | 'low' | 'none';

export interface TaskEvent {
  id: ID;
  at: ISODate;
  actor:
    | { kind: 'user' }
    | { kind: 'agent'; agentId: ID }
    | { kind: 'system' }
    | { kind: 'external'; name: string };
  text: string;
  /** The Core's history code, e.g. `::status:done`. Comment text never doubles as a code there. */
  code?: string;
  /** Set when a workflow rule or the other tracker made the change. */
  via?: WorkflowTrigger | 'external';
  undoable?: boolean;
}

/** A branch or pull request that names the task, waiting for the user to accept it. */
export interface TaskLinkSuggestion {
  id: ID;
  repoId: ID;
  kind: 'branch' | 'pull-request';
  ref: string;
  foundIn: 'branch' | 'title' | 'body';
  createdAt: ISODate;
}

/** The issue behind a task that lives in another tracker. */
export interface TaskExternal {
  key: string;
  url: string;
  linkId?: ID;
  sync: 'synced' | 'pending' | 'held' | 'conflict' | 'disconnected';
  assignee?: string;
}

/** A value that has not reached the other tracker. */
export interface TaskPush {
  id: ID;
  field: 'state' | 'title' | 'description' | 'priority' | 'due' | 'labels' | 'assignee' | 'comment';
  value: string;
  eventId?: ID;
  state: 'awaiting-user' | 'pending' | 'sending' | 'conflict';
  reason?: 'held_text' | 'other_issue' | 'agent_comment';
  sources?: string[];
  errorCode?: string;
  since: ISODate;
}

export interface Task {
  id: ID;
  /** Short human key, e.g. "KODA-41". */
  key: string;
  title: string;
  description: string;
  /** Kind of the task's current state; kept in step with `stateId`. */
  status: TaskStatus;
  /** The workflow state the task is in. Absent means the first state of its `status` kind. */
  stateId?: ID;
  priority: TaskPriority;
  assigneeAgentId?: ID;
  labels: string[];
  /** Why the task is blocked on the user, when status is needs-you. */
  waitingReason?: string;
  subtasks: { id: ID; title: string; done: boolean }[];
  links: {
    id?: ID;
    kind: 'conversation' | 'pull-request' | 'issue' | 'url';
    label: string;
    href: string;
  }[];
  events: TaskEvent[];
  source?: 'koda' | 'github' | 'gitlab' | 'linear' | 'jira';
  repoId?: ID;
  external?: TaskExternal;
  development?: TaskDevelopment;
  linkSuggestions?: TaskLinkSuggestion[];
  pushes?: TaskPush[];
  /** Sent back with an edit, so a change made elsewhere is not overwritten. */
  version?: number;
  createdAt: ISODate;
  updatedAt: ISODate;
  dueAt?: ISODate;
}

export interface AutomationRun {
  id: ID;
  startedAt: ISODate;
  /** `null` = not known, or the run never started. */
  durationSeconds: number | null;
  status: 'queued' | 'success' | 'failed' | 'running' | 'skipped' | 'cancelled';
  summary: string;
  tokens: number | null;
  /** The mock's single amount. The Core sends the two below (L21 §5.3). */
  costUsd?: number;
  billedUsd?: number | null;
  /** Subscription work at API prices: an estimate, never added to `billedUsd`. */
  equivalentUsd?: number | null;
  cause?: 'schedule' | 'event' | 'webhook' | 'manual' | 'test' | 'catch-up';
  skipReason?:
    | 'precheck'
    | 'unchanged'
    | 'no-update'
    | 'overlap'
    | 'missed'
    | 'rate-limit'
    | 'loop'
    | 'agent-paused'
    | 'kill-switch'
    | 'audience';
  missedCount?: number;
  error?: { code: string; params?: Record<string, string | number> };
  origin?: 'local' | 'host';
  hostId?: ID;
  conversationId?: ID;
  sessionId?: ID;
}

export interface Automation extends AutomationSettings {
  id: ID;
  name: string;
  description: string;
  /** `null` once the agent was deleted; the automation stays paused. */
  agentId: ID | null;
  trigger: RoutineTrigger;
  prompt: string;
  /** Where the result is delivered. */
  destination: { kind: 'conversation' | 'inbox' | 'none'; label: string; conversationId?: ID };
  enabled: boolean;
  runs: AutomationRun[];
  nextRunAt?: ISODate;
  createdAt: ISODate;
}

export interface InboxItem {
  id: ID;
  kind: 'decision' | 'mention' | 'finished' | 'failed' | 'automation' | 'review';
  title: string;
  body: string;
  agentId?: ID;
  href: string;
  at: ISODate;
  read: boolean;
  /** Where it happened, e.g. "#launch" or "acme/web #412". */
  source?: string;
  /** Longer content for the preview: what a decision will do, a summary, or an error log. */
  detail?: string;
}
