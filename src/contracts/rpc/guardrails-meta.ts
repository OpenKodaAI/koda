import { defineAccessFor, type ProcedureMeta } from '../procedure-meta';
import type { AnswerInput } from './approvals';
import type { SetAllowUnsandboxedInput } from './guardrails';

/**
 * Metadata of `guardrails.*` and `approvals.*` (L09 §3.1–§3.2, which is authoritative for access).
 * Every query depends on the `guardrails` collection, which also carries approvals (Q18). Scopes
 * (L24 §5.6): reads `read`; answering approvals `approve`; other remote commands `manage`. None is
 * sensitive. Every widening is local-only; narrowings stay remote-allowed (L09 §3.2).
 */

const SINCE = '0.4';
const SMALL_INPUT = 4_096;
const guardrails = () => ['guardrails'] as const;

const read = {
  kind: 'query',
  access: 'remote-allowed',
  scope: 'read',
  since: SINCE,
  topics: guardrails,
} as const;
const localRead = {
  kind: 'query',
  access: 'local-only',
  since: SINCE,
  topics: guardrails,
} as const;
const local = {
  kind: 'command',
  access: 'local-only',
  since: SINCE,
  maxInputBytes: SMALL_INPUT,
} as const;
const approve = {
  kind: 'command',
  access: 'remote-allowed',
  scope: 'approve',
  since: SINCE,
  maxInputBytes: 16_384,
} as const;

/** What the owner's `loadForAccess` returns for an approval command (undefined: no such row). */
export interface ApprovalAccessRow {
  answerableBy: 'any' | 'local-desktop';
}

/**
 * `approvals.answer`: a rule is edited on the desktop, and without a stored row it fails closed. Who
 * may answer the row is for L09 §5.8.3 to say, with its own codes: a device may answer its own call.
 */
export const answerAccessFor = defineAccessFor<Partial<AnswerInput>, ApprovalAccessRow | undefined>(
  (input, stored) => (stored && input.ruleEdit === undefined ? 'remote-allowed' : 'local-only'),
);

/** `approvals.retry` / `continueWithout`: what only the desktop may answer is local-only. */
export const retryAccessFor = defineAccessFor<unknown, ApprovalAccessRow | undefined>(
  (_input, stored) => (stored?.answerableBy === 'any' ? 'remote-allowed' : 'local-only'),
);

/** Turning `allowUnsandboxed` on is a widening (local-only); turning it off narrows. */
export const allowUnsandboxedAccessFor = defineAccessFor<SetAllowUnsandboxedInput>((input) =>
  input.value ? 'local-only' : 'remote-allowed',
);

export const guardrailsMeta = {
  'guardrails.state': read,
  'guardrails.rules': read,
  'guardrails.egress': read,
  'guardrails.budgets': { ...read, topics: () => ['guardrails', 'usage'] },
  // A locked vault and a changed database lower the mode that it names (L09 §5.1).
  'guardrails.enforcement': { ...read, topics: () => ['guardrails', 'agents', 'vault'] },
  'guardrails.explain': localRead,
  /** Reads up to 90 days of decisions: a read-worker candidate (Q15). */
  'guardrails.audit': { ...localRead, heavy: true },
  'guardrails.createRule': local,
  'guardrails.updateRule': local,
  'guardrails.deleteRule': local,
  'guardrails.confirmRule': local,
  'guardrails.addEgressHost': local,
  'guardrails.removeEgressHost': local,
  'guardrails.setBudget': local,
  'guardrails.removeBudget': local,
  'guardrails.setLimits': { ...local, idempotent: true },
  'guardrails.setAllowUnsandboxed': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'manage',
    since: SINCE,
    idempotent: true,
    accessFor: allowUnsandboxedAccessFor,
    maxInputBytes: SMALL_INPUT,
  },
  'guardrails.clearFileTaint': local,
  /** Stops everything: always accepted (L02 §5.12, L09 §5.16). */
  'guardrails.engageKillSwitch': {
    kind: 'command',
    access: 'remote-allowed',
    scope: 'manage',
    since: SINCE,
    idempotent: true,
    allowedWhileDraining: true,
    allowedAtCriticalDisk: true,
    maxInputBytes: SMALL_INPUT,
  },
  'guardrails.releaseKillSwitch': local,
  /** `confirmAnchor` asks for a native confirmation (L03 §5.14 "Anchor unreadable"). */
  'guardrails.reviewIntegrity': { ...local, nativeConfirm: true, timeoutMs: 600_000 },
  'approvals.list': read,
  'approvals.get': read,
  /** The proof of a device is up to 22 KB (L24 §5.9). */
  'approvals.answer': {
    ...approve,
    idempotent: true,
    accessFor: answerAccessFor,
    maxInputBytes: 32_768,
  },
  'approvals.retry': { ...approve, accessFor: retryAccessFor },
  'approvals.continueWithout': { ...approve, accessFor: retryAccessFor },
} as const satisfies Record<string, ProcedureMeta>;
