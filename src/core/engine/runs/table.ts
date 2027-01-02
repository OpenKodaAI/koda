import type { HoldReason, RunState } from '@koda/contracts/entities/session';
import type { RunEventName, TransitionFacts } from './ports';

/**
 * The run state machine of L06 §4.1 as data: one entry per row (sub-rows included), matched in
 * order on `(from, event, guard)`. The kill-switch invariant (core5#3) is part of each row: `park`
 * rows end in `paused (resume_to = queued)` while the switch is engaged, `refuse` rows fail
 * `guardrail.killed` (a system event: no change). A command for a pair no row matches fails
 * `run.invalid_transition`; a system event for such a pair changes nothing (criterion 5).
 */

/** `resume_to` as stored: a state, or `held:approval-expired` (row 12, 19a). */
export type ResumeTo = 'queued' | 'waiting_approval' | 'waiting_input' | 'held:approval-expired';

/** The run as the table sees it. `new` is the pseudo-state before enqueue (row 1). */
export interface RunSnapshot {
  state: RunState | 'new';
  holdReason: HoldReason | null;
  resumeTo: ResumeTo | null;
  pauseRequested: boolean;
  runtime: 'native' | 'external';
  /** A step of the run is `unknown` (rows 21, 22, 37, 38). */
  hasUnknownStep: boolean;
}

export interface Env extends TransitionFacts {
  killEngaged: boolean;
}

export interface Target {
  state: RunState;
  holdReason?: HoldReason;
  resumeTo?: ResumeTo | null;
  pauseRequested?: boolean;
  /** Error code stored on the run (`runs.error_code`). */
  errorCode?: string;
}

type Guard = (s: RunSnapshot, e: Env) => boolean;
type To = (s: RunSnapshot, e: Env) => Target | { refuse: 'run.outcome_unknown' };

export interface Row {
  id: string;
  from: readonly (RunState | 'new')[];
  /** Only for `held` sources: the hold reason the row needs. */
  hold?: HoldReason;
  event: RunEventName;
  guard?: Guard;
  to: To;
  kill?: 'park' | 'refuse';
  /** Facts that satisfy `guard` (the table-driven test applies each row with them). */
  sample?: Partial<Env> & { snapshot?: Partial<RunSnapshot> };
}

/** Events a person (or device) sends; anything else is a system event (§4.1 sentence under it). */
export const COMMAND_EVENTS: ReadonlySet<RunEventName> = new Set<RunEventName>([
  'enqueue',
  'answered',
  'budget_stop',
  'retry',
  'continue_without',
  'steer',
  'pause',
  'unknown_resolved',
  'resume',
  'stop',
  'worker_stop',
  'model_switched',
]);

const NON_TERMINAL: readonly RunState[] = [
  'queued',
  'running',
  'waiting_approval',
  'waiting_input',
  'paused',
  'held',
  'interrupted',
];
const WAITING: readonly RunState[] = ['waiting_approval', 'waiting_input'];
const native: Guard = (s) => s.runtime === 'native';
const external: Guard = (s) => s.runtime === 'external';
const queued: Target = { state: 'queued', resumeTo: null };
const held = (reason: HoldReason): Target => ({ state: 'held', holdReason: reason });
const same = (s: RunSnapshot): Target => ({
  state: s.state === 'new' ? 'queued' : s.state,
  ...(s.holdReason ? { holdReason: s.holdReason } : {}),
});
const busy = (e: Env): HoldReason =>
  e.holdReason === 'worktree-busy' || e.holdReason === 'agent-busy' ? e.holdReason : 'task-limit';
const pausedFrom = (s: RunSnapshot): ResumeTo =>
  s.state === 'waiting_approval' || s.state === 'waiting_input'
    ? s.state
    : s.state === 'held' && s.holdReason === 'approval-expired'
      ? 'held:approval-expired'
      : 'queued';
const CONTINUABLE = new Set(['tool', 'instructions.write', 'egress']);

export const TRANSITIONS: readonly Row[] = [
  { id: '1', from: ['new'], event: 'enqueue', to: () => queued, kill: 'refuse' },
  {
    id: '3',
    from: ['queued'],
    event: 'dispatch',
    guard: (_s, e) => !!e.holdReason,
    to: (_s, e) => held(e.holdReason ?? 'task-limit'),
    sample: { holdReason: 'task-limit' },
  },
  {
    id: '2',
    from: ['queued'],
    event: 'dispatch',
    to: () => ({ state: 'running' }),
    kill: 'refuse',
  },
  {
    id: '5',
    from: ['held'],
    event: 'clear',
    guard: (_s, e) => !!e.holdReason,
    to: (_s, e) => held(e.holdReason ?? 'task-limit'),
    sample: { holdReason: 'agent-busy' },
  },
  { id: '4', from: ['held'], event: 'clear', to: () => ({ state: 'running' }), kill: 'park' },
  {
    id: '6',
    from: ['running'],
    event: 'approval_requested',
    to: () => ({ state: 'waiting_approval' }),
  },
  {
    id: '6a',
    from: ['running'],
    event: 'unknown_raised',
    to: () => ({ state: 'waiting_approval' }),
  },
  { id: '7', from: ['running'], event: 'limit_reached', to: () => ({ state: 'waiting_approval' }) },
  { id: '8', from: ['running'], event: 'input_requested', to: () => ({ state: 'waiting_input' }) },
  {
    id: '10',
    from: WAITING,
    event: 'answered',
    guard: (s, e) => native(s, e) && e.slotFree === false,
    to: (_s, e) => held(busy(e)),
    kill: 'park',
    sample: { slotFree: false },
  },
  { id: '9', from: WAITING, event: 'answered', to: () => ({ state: 'running' }), kill: 'park' },
  {
    id: '11',
    from: ['waiting_approval'],
    event: 'budget_stop',
    to: (_s, e) => ({ state: 'cancelled', errorCode: e.errorCode ?? 'limit.reached' }),
  },
  {
    id: '12',
    from: ['waiting_approval'],
    event: 'approval_expired',
    guard: native,
    to: () => held('approval-expired'),
  },
  {
    id: '12a',
    // A question of another call of the same turn can have come first.
    from: ['waiting_approval', 'waiting_input'],
    event: 'approval_expired',
    guard: external,
    to: () => held('approval-expired'),
    sample: { snapshot: { runtime: 'external' } },
  },
  {
    id: '12p',
    from: ['paused'],
    event: 'approval_expired',
    guard: (s) => s.resumeTo === 'waiting_approval',
    to: () => ({ state: 'paused', resumeTo: 'held:approval-expired' }),
    sample: { snapshot: { resumeTo: 'waiting_approval' } },
  },
  {
    id: '12b+',
    from: ['waiting_input'],
    event: 'input_expired',
    guard: (s, e) => native(s, e) && e.slotFree === false,
    to: (_s, e) => held(busy(e)),
    kill: 'park',
    sample: { slotFree: false },
  },
  {
    id: '12b',
    from: ['waiting_input'],
    event: 'input_expired',
    to: () => ({ state: 'running' }),
    kill: 'park',
  },
  {
    id: '12c',
    from: ['running', 'waiting_approval', 'waiting_input'],
    event: 'unknown_expired',
    to: () => held('approval-expired'),
  },
  {
    id: '13',
    from: ['held'],
    hold: 'approval-expired',
    event: 'retry',
    guard: (s, e) => native(s, e) && e.approvalKind !== 'outcome_unknown',
    to: (_s, e) => (e.requestOpen ? { state: 'waiting_approval' } : queued),
    kill: 'refuse',
    sample: { approvalKind: 'tool' },
  },
  {
    id: '13a',
    from: ['held'],
    hold: 'approval-expired',
    event: 'retry',
    guard: (s, e) => external(s, e) && e.approvalKind !== 'outcome_unknown',
    to: () => queued,
    kill: 'refuse',
    sample: { approvalKind: 'tool', snapshot: { runtime: 'external' } },
  },
  {
    id: '13b',
    from: NON_TERMINAL,
    event: 'retry_lost',
    guard: external,
    to: (s, e) =>
      s.state === 'paused' || e.killEngaged
        ? { state: 'paused', resumeTo: 'held:approval-expired' }
        : held('approval-expired'),
    sample: { snapshot: { runtime: 'external' } },
  },
  {
    id: '14',
    from: ['held'],
    hold: 'approval-expired',
    event: 'continue_without',
    guard: (_s, e) => CONTINUABLE.has(e.approvalKind ?? ''),
    to: () => queued,
    kill: 'refuse',
    sample: { approvalKind: 'egress' },
  },
  {
    id: '16b',
    from: ['running', ...WAITING],
    event: 'steer',
    guard: (_s, e) => e.steerMayJoin === false,
    to: same,
    sample: { steerMayJoin: false },
  },
  { id: '15', from: ['running'], event: 'steer', to: () => ({ state: 'running' }) },
  {
    id: '16a',
    from: WAITING,
    event: 'steer',
    guard: (_s, e) => e.unknownPending === true,
    to: () => ({ state: 'waiting_approval' }),
    sample: { unknownPending: true },
  },
  {
    id: '16+',
    from: WAITING,
    event: 'steer',
    guard: (s, e) => native(s, e) && e.slotFree === false,
    to: (_s, e) => held(busy(e)),
    kill: 'park',
    sample: { slotFree: false },
  },
  { id: '16', from: WAITING, event: 'steer', to: () => ({ state: 'running' }), kill: 'park' },
  {
    id: '17',
    from: ['running'],
    event: 'pause',
    guard: native,
    to: () => ({ state: 'running', pauseRequested: true }),
  },
  {
    id: '17a',
    from: ['running', ...WAITING],
    event: 'pause',
    guard: external,
    to: () => ({ state: 'paused', resumeTo: 'queued' }),
    sample: { snapshot: { runtime: 'external' } },
  },
  {
    id: '18',
    from: [...WAITING, 'queued', 'held'],
    event: 'pause',
    to: (s) => ({ state: 'paused', resumeTo: pausedFrom(s) }),
  },
  {
    id: '17s',
    from: ['running'],
    event: 'step_boundary',
    guard: (s) => s.pauseRequested,
    to: () => ({ state: 'paused', resumeTo: 'queued', pauseRequested: false }),
    sample: { snapshot: { pauseRequested: true } },
  },
  {
    id: '19',
    from: ['running', ...WAITING],
    event: 'kill',
    to: () => ({ state: 'paused', resumeTo: 'queued', pauseRequested: false }),
  },
  {
    id: '19a',
    from: ['queued', 'held'],
    event: 'kill',
    to: (s) => ({
      state: 'paused',
      resumeTo: pausedFrom(s) === 'held:approval-expired' ? 'held:approval-expired' : 'queued',
    }),
  },
  {
    id: '19b-p',
    from: ['paused'],
    event: 'unknown_resolved',
    to: (s) => ({
      state: 'paused',
      resumeTo: s.resumeTo === 'held:approval-expired' ? 'queued' : s.resumeTo,
    }),
  },
  {
    id: '19b-i',
    from: ['interrupted'],
    event: 'unknown_resolved',
    to: () => ({ state: 'interrupted' }),
  },
  {
    id: '19b-h',
    from: ['held'],
    hold: 'approval-expired',
    event: 'unknown_resolved',
    to: () => queued,
    kill: 'park',
  },
  {
    id: '20',
    from: ['paused'],
    event: 'resume',
    guard: (s, e) =>
      s.resumeTo === 'held:approval-expired' ||
      ((s.resumeTo === 'waiting_approval' || s.resumeTo === 'waiting_input') &&
        e.requestOpen === true),
    to: (s) =>
      s.resumeTo === 'held:approval-expired'
        ? { ...held('approval-expired'), resumeTo: null }
        : {
            state: s.resumeTo === 'waiting_input' ? 'waiting_input' : 'waiting_approval',
            resumeTo: null,
          },
    kill: 'refuse',
    sample: { snapshot: { resumeTo: 'held:approval-expired' } },
  },
  {
    id: '22',
    from: ['paused'],
    event: 'resume',
    guard: (s) => s.hasUnknownStep,
    to: () => ({ refuse: 'run.outcome_unknown' }),
    kill: 'refuse',
    sample: { snapshot: { hasUnknownStep: true } },
  },
  { id: '21', from: ['paused'], event: 'resume', to: () => queued, kill: 'refuse' },
  {
    id: '23',
    from: ['paused'],
    event: 'answered',
    to: () => ({ state: 'paused', resumeTo: 'queued' }),
  },
  {
    id: '23a',
    from: ['interrupted'],
    event: 'answered',
    guard: native,
    to: () => ({ state: 'interrupted' }),
  },
  {
    id: '24',
    from: NON_TERMINAL,
    event: 'stop',
    to: (_s, e) => ({ state: 'cancelled', ...(e.errorCode ? { errorCode: e.errorCode } : {}) }),
  },
  {
    id: '25',
    from: ['running'],
    event: 'final',
    to: () => ({ state: 'completed', pauseRequested: false }),
  },
  {
    id: '26',
    from: ['running'],
    event: 'error',
    to: (_s, e) => ({
      state: 'failed',
      pauseRequested: false,
      ...(e.errorCode ? { errorCode: e.errorCode } : {}),
    }),
  },
  { id: '27', from: ['running'], event: 'usage_limit', to: () => held('usage-limit') },
  { id: '28', from: ['running'], event: 'budget_run', to: () => ({ state: 'waiting_approval' }) },
  { id: '28a', from: ['running', 'queued'], event: 'budget_hold', to: () => held('budget') },
  {
    id: '29',
    from: ['held'],
    hold: 'budget',
    event: 'budget_clear',
    to: () => queued,
    kill: 'park',
  },
  {
    id: '30',
    from: ['held'],
    hold: 'usage-limit',
    event: 'model_switched',
    to: () => queued,
    kill: 'park',
  },
  {
    id: '30a',
    from: ['held'],
    hold: 'usage-limit',
    event: 'resume',
    to: () => queued,
    kill: 'refuse',
  },
  {
    id: '31',
    from: ['running'],
    event: 'condition',
    guard: native,
    to: (_s, e) => held(e.holdReason ?? 'offline'),
  },
  {
    id: '31a',
    from: ['running', ...WAITING],
    event: 'condition',
    guard: external,
    to: (_s, e) => held(e.holdReason ?? 'offline'),
    sample: { snapshot: { runtime: 'external' } },
  },
  // Row 31c is the same move: the backlog of the host is full.
  { id: '31b', from: ['running'], event: 'home_deferred', to: () => held('home') },
  {
    id: '32',
    from: ['running'],
    event: 'quit',
    to: () => ({ state: 'interrupted', pauseRequested: false }),
  },
  {
    id: '33',
    from: ['running'],
    event: 'boot_found',
    to: () => ({ state: 'interrupted', pauseRequested: false }),
  },
  {
    id: '34',
    from: WAITING,
    event: 'boot_found',
    guard: external,
    to: () => ({ state: 'interrupted' }),
    sample: { snapshot: { runtime: 'external' } },
  },
  {
    id: '35',
    from: WAITING,
    event: 'boot_found',
    guard: (s, e) => native(s, e) && e.requestOpen === false,
    to: () => ({ state: 'interrupted' }),
    sample: { requestOpen: false },
  },
  {
    id: '36',
    from: ['running', ...WAITING],
    event: 'cli_exit',
    guard: (s, e) => external(s, e) && e.resumable === true,
    to: () => ({ state: 'interrupted' }),
    sample: { resumable: true, snapshot: { runtime: 'external' } },
  },
  {
    id: '36a',
    from: ['running', ...WAITING],
    event: 'cli_exit',
    guard: external,
    to: () => ({ state: 'failed', errorCode: 'runtime.process_exited' }),
    sample: { snapshot: { runtime: 'external' } },
  },
  {
    id: '38',
    from: ['interrupted'],
    event: 'resume',
    guard: (s) => s.hasUnknownStep,
    to: () => ({ refuse: 'run.outcome_unknown' }),
    sample: { snapshot: { hasUnknownStep: true } },
  },
  { id: '37', from: ['interrupted'], event: 'resume', to: () => queued, kill: 'park' },
  // A person stopped a worker: it keeps its place, and only a person continues it (L19 §4.1).
  {
    id: '39',
    from: NON_TERMINAL.filter((state) => state !== 'interrupted'),
    event: 'worker_stop',
    to: () => ({
      state: 'interrupted',
      errorCode: 'run.user_stopped',
      pauseRequested: false,
      resumeTo: null,
    }),
  },
];

export type Decision =
  | { kind: 'move'; row: Row; target: Target }
  | { kind: 'refuse'; row: Row; code: 'guardrail.killed' | 'run.outcome_unknown' }
  | { kind: 'none' };

const PARKED: Target = { state: 'paused', resumeTo: 'queued', pauseRequested: false };

/** The §4.1 decision for one event: the first matching row, with the kill-switch invariant. */
export function decide(snapshot: RunSnapshot, event: RunEventName, env: Env): Decision {
  for (const row of TRANSITIONS) {
    if (row.event !== event || !row.from.includes(snapshot.state)) continue;
    if (row.hold && snapshot.holdReason !== row.hold) continue;
    if (row.guard && !row.guard(snapshot, env)) continue;
    if (env.killEngaged && row.kill === 'refuse') {
      return { kind: 'refuse', row, code: 'guardrail.killed' };
    }
    const target = row.to(snapshot, env);
    if ('refuse' in target) return { kind: 'refuse', row, code: target.refuse };
    const leadsOn = target.state === 'queued' || target.state === 'running';
    if (env.killEngaged && (row.kill === 'park' || leadsOn)) {
      return { kind: 'move', row, target: PARKED };
    }
    return { kind: 'move', row, target };
  }
  return { kind: 'none' };
}
