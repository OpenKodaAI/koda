import { oc } from '@orpc/contract';
import * as z from 'zod';
import {
  ApprovalAnswerSchema,
  ApprovalKindSchema,
  ApprovalSchema,
  ApprovalStateSchema,
} from '../entities/approval';
import { UserVerificationSchema } from '../entities/remote';
import { RuleFieldsSchema } from '../entities/guardrails';
import { ApprovalIdSchema, SessionIdSchema } from '../entities/session';
import { CursorSchema, OkSchema, commandInput, commandResult, page } from './common';

/**
 * `approvals.*` of L09 §3.1–§3.2 (M3). Approvals publish under the `guardrails` collection (L00
 * §4.6 lists no `approvals` collection; Q18). Not sensitive: an answer carries no secret; Secure
 * Form values travel only through `secrets.submitRequested` (R92).
 */

/** `approvals.list` — errors: none. */
export const list = oc
  .input(
    z.strictObject({
      state: ApprovalStateSchema.default('pending'),
      kind: ApprovalKindSchema.optional(),
      sessionId: SessionIdSchema.optional(),
      cursor: CursorSchema.optional(),
    }),
  )
  .output(page(ApprovalSchema, 200));

/** `approvals.get` — errors: `approval.not_found`. */
export const get = oc
  .input(z.strictObject({ approvalId: ApprovalIdSchema }))
  .output(ApprovalSchema);

/**
 * `approvals.answer`. `clickAt` (epoch ms of the pointer event) is required from `local-desktop`
 * while a desktop computer session is live (L23, M9). Idempotent per `(approvalId, answer)`; a
 * different second answer is `approval.already_resolved`. Errors: `approval.not_found`,
 * `approval.already_resolved`, `approval.expired`, `approval.forbidden_principal`,
 * `approval.invalid_answer`, `approval.always_not_offered`, `approval.injected_input`.
 */
export const AnswerInputSchema = commandInput({
  approvalId: ApprovalIdSchema,
  answer: ApprovalAnswerSchema,
  ruleEdit: RuleFieldsSchema.optional(),
  /** The proof of the device that made the call, for `remote_call` only (L24 §5.9). */
  userVerification: UserVerificationSchema.optional(),
  clickAt: z.number().int().min(0).optional(),
});
export type AnswerInput = z.infer<typeof AnswerInputSchema>;

export const answer = oc.input(AnswerInputSchema).output(
  commandResult(
    ApprovalSchema.extend({
      ruleCreated: z.boolean(),
      warning: z.literal('memory.pin_limit').optional(),
    }),
  ),
);

/** `approvals.retry` (expired, blocking kind) — errors: `approval.not_found`, `approval.not_expired`, `guardrail.killed`. */
export const retry = oc
  .input(commandInput({ approvalId: ApprovalIdSchema }))
  .output(commandResult(z.union([ApprovalSchema, OkSchema])));

/** `approvals.continueWithout` — errors: `approval.not_expired`, `approval.not_continuable`, `guardrail.killed`. */
export const continueWithout = oc
  .input(commandInput({ approvalId: ApprovalIdSchema }))
  .output(commandResult(OkSchema));

export const approvalsContract = { list, get, answer, retry, continueWithout };
