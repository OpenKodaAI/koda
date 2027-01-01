/** Approvals of package A (L09 §4.1, §5.8): raise, answer, expiry, retry, cancel passes. */
export { createApprovals, type ApprovalsService } from './service';
export type { ApprovalsDeps } from './context';
export type { AnswerInput, AnswerOutcome } from './answer';
export type { RemoteCalls } from './remote-call';
export type { ListApprovalsInput } from './list';
export type { RetryValue } from './retry';
export { KIND_SPECS, expiresAt, optionsFor } from './kinds';
export { MAX_PENDING_PER_RUN } from './raise';
export type * from './ports';
