import type { ComputerState } from '@koda/contracts/views/computer';

/** The state machine of a session (L23 §4.1), as data. `service.ts` applies it and nobody else. */

export const SESSION_EVENTS = [
  'ready',
  'action',
  'needs_approval',
  'approved',
  'denied',
  'tainted',
  'takeover_requested',
  'takeover_done',
  'user_input',
  'display_changed',
  'resume',
  'stop',
  'limit',
  'run_ended',
  'error',
] as const;
export type SessionEvent = (typeof SESSION_EVENTS)[number];

/** `ignored`: the event cannot occur in that state. `rejected`: the tool call gets an error. */
export type Step = ComputerState | 'ignored' | 'rejected';

type Row = Partial<Record<SessionEvent, Step>>;

/**
 * A cell that is not here is `ignored`. `display_changed` that stays in its state is remembered: the
 * session pauses when it would become active.
 */
export const TRANSITIONS: Record<ComputerState, Row> = {
  starting: {
    ready: 'active',
    needs_approval: 'awaiting_approval',
    denied: 'ended',
    tainted: 'starting',
    display_changed: 'starting',
    stop: 'ended',
    run_ended: 'ended',
    error: 'ended',
  },
  active: {
    action: 'active',
    needs_approval: 'awaiting_approval',
    tainted: 'active',
    takeover_requested: 'taken_over',
    user_input: 'paused',
    display_changed: 'paused',
    stop: 'ended',
    limit: 'ended',
    run_ended: 'ended',
    error: 'ended',
  },
  awaiting_approval: {
    approved: 'active',
    denied: 'active',
    tainted: 'awaiting_approval',
    display_changed: 'awaiting_approval',
    stop: 'ended',
    limit: 'ended',
    run_ended: 'ended',
  },
  taken_over: {
    action: 'rejected',
    tainted: 'taken_over',
    display_changed: 'taken_over',
    takeover_done: 'active',
    stop: 'ended',
    limit: 'ended',
    run_ended: 'ended',
  },
  paused: {
    action: 'rejected',
    tainted: 'paused',
    display_changed: 'paused',
    resume: 'active',
    stop: 'ended',
    limit: 'ended',
    run_ended: 'ended',
  },
  ended: {},
};

export const next = (state: ComputerState, event: SessionEvent): Step =>
  TRANSITIONS[state][event] ?? 'ignored';
