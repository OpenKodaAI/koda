import type { ApprovalAnswer, ApprovalKind } from '@koda/contracts/entities/approval';
import type { GuardrailLimits } from '@koda/contracts/entities/guardrails';
import { RUN_NON_TERMINAL_STATES } from '@koda/contracts/entities/session';
import type { ApprovalCalls, ApprovalRequest } from './ports';

/**
 * The approval kinds table of L09 §5.8.1 as data: whether the run waits on it, the options it
 * offers, who may answer, which expiry applies, and which expired kinds `continueWithout` accepts.
 */

export interface KindSpec {
  /** The run waits on it (`waiting_approval`); otherwise the tool ran in proposal mode. */
  blocking: boolean;
  /** Every option the kind can offer, in card order (`always-allow` only when offered). */
  options: readonly ApprovalAnswer[];
  answerableBy: 'any' | 'local-desktop';
  /** `attended`: attended / unattended expiry; `remote`: the remote-call expiry; `unknown`: §5.8.1. */
  expiry: 'attended' | 'remote' | 'unknown';
  /** `approvals.continueWithout` applies (there is a call to deny, §5.8.2 item 6). */
  continuable: boolean;
}

const ALLOW_DENY: readonly ApprovalAnswer[] = ['allow-once', 'deny'];

export const KIND_SPECS: Readonly<Record<ApprovalKind, KindSpec>> = {
  tool: {
    blocking: true,
    options: ['allow-once', 'allow-session', 'always-allow', 'deny'],
    answerableBy: 'any',
    expiry: 'attended',
    continuable: true,
  },
  'instructions.write': {
    blocking: true,
    options: ALLOW_DENY,
    answerableBy: 'any',
    expiry: 'attended',
    continuable: true,
  },
  egress: {
    blocking: true,
    options: ['allow-once', 'always-allow', 'deny'],
    answerableBy: 'any',
    expiry: 'attended',
    continuable: true,
  },
  limit: {
    blocking: true,
    options: ['continue', 'stop'],
    answerableBy: 'any',
    expiry: 'attended',
    continuable: false,
  },
  budget: {
    blocking: true,
    options: ['extend', 'stop'],
    answerableBy: 'any',
    expiry: 'attended',
    continuable: false,
  },
  'memory.write': {
    blocking: false,
    options: ALLOW_DENY,
    answerableBy: 'any',
    expiry: 'attended',
    continuable: false,
  },
  'memory.delete': {
    blocking: false,
    options: ALLOW_DENY,
    answerableBy: 'any',
    expiry: 'attended',
    continuable: false,
  },
  'skill.write': {
    blocking: false,
    options: ALLOW_DENY,
    answerableBy: 'any',
    expiry: 'attended',
    continuable: false,
  },
  remote_call: {
    blocking: false,
    options: ALLOW_DENY,
    answerableBy: 'local-desktop',
    expiry: 'remote',
    continuable: false,
  },
  outcome_unknown: {
    blocking: true,
    options: ['happened', 'run_again', 'skip'],
    answerableBy: 'local-desktop',
    expiry: 'unknown',
    continuable: false,
  },
};

/** Kinds `always-allow` may ever be offered on (§5.8.1: `tool` and `egress`). */
const ALWAYS_KINDS: ReadonlySet<ApprovalKind> = new Set(['tool', 'egress']);

/** Answers a device may give (§5.8.3); `always-allow` from a device becomes a pending rule. */
export const DEVICE_ANSWERS: ReadonlySet<ApprovalAnswer> = new Set([
  'allow-once',
  'always-allow',
  'deny',
  'continue',
  'extend',
  'stop',
]);

/** L06 §6.2 keeps paused and interrupted runs eligible, but never a terminal run. */
export function isNonTerminal(status: string | undefined): boolean {
  return RUN_NON_TERMINAL_STATES.some((state) => state === status);
}

export function canReplay(
  calls: Pick<ApprovalCalls, 'info'>,
  stepId: string | null,
  status: string | undefined,
): boolean {
  return stepId !== null && isNonTerminal(status) && calls.info(stepId)?.executor === 'koda';
}

/**
 * The options of one approval: the kind's options, minus `always-allow` unless it is offered
 * (every reason offers it, attended run; §5.2 "Unattended runs"), minus `run_again` unless the
 * call may run again (`executor = koda` and a non-terminal run, L06 §6.2).
 */
export function optionsFor(
  input: ApprovalRequest,
  flags: {
    alwaysOffered: boolean;
    sessionOffered: boolean;
    calls: Pick<ApprovalCalls, 'info'>;
    status: string | undefined;
  },
): ApprovalAnswer[] {
  return KIND_SPECS[input.kind].options.filter((option) => {
    if (option === 'always-allow') return flags.alwaysOffered;
    if (option === 'allow-session') return flags.sessionOffered;
    if (option === 'run_again') {
      return input.runAgain !== false && canReplay(flags.calls, input.stepId, flags.status);
    }
    return true;
  });
}

/** Whether `always-allow` can be offered at all for this kind and run (§5.8.1, §5.14). */
export function alwaysAllowed(kind: ApprovalKind, unattended: boolean): boolean {
  return ALWAYS_KINDS.has(kind) && !unattended;
}

/**
 * Expiry time of a new approval (§5.8.1, settings of §2.5): attended 24 h / unattended 30 min by
 * default, `remote_call` 10 min, `outcome_unknown` never when attended, the unattended expiry when
 * unattended. `null` = never.
 */
export function expiresAt(
  kind: ApprovalKind,
  unattended: boolean,
  now: number,
  limits: Pick<GuardrailLimits, 'attendedMinutes' | 'unattendedMinutes' | 'remoteCallMinutes'>,
): number | null {
  const minutes = (n: number) => now + n * 60_000;
  switch (KIND_SPECS[kind].expiry) {
    case 'remote':
      return minutes(limits.remoteCallMinutes);
    case 'unknown':
      return unattended ? minutes(limits.unattendedMinutes) : null;
    case 'attended':
      return minutes(unattended ? limits.unattendedMinutes : limits.attendedMinutes);
  }
}
