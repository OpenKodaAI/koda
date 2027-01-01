/**
 * The M3 error codes (m3-work-breakdown §2.3), spread into `ERROR_CATALOGUE` by `errors.ts`. Kept
 * in a separate file so the catalogue stays under the size rule; each block names its owning
 * L-doc table. Retryable flags follow the owner's column; owners without one (L07, L08, L22) are
 * `false` except timeouts and capacity refusals, which a client may repeat unchanged.
 */
export const M3_ERROR_CATALOGUE = {
  // L06 §3.5 and the §3.2 errors column
  'run.not_found': { retryable: false },
  'run.invalid_transition': { retryable: false },
  'run.outcome_unknown': { retryable: false },
  'run.user_stopped': { retryable: false },
  'run.interrupted': { retryable: false },
  'run.step_skipped': { retryable: false },
  'run.external_session_required': { retryable: false },
  'queue.full': { retryable: true },
  'conversation.read_only': { retryable: false },
  'session.not_found': { retryable: false },
  'message.not_found': { retryable: false },
  'message.empty': { retryable: false },
  'message.not_retryable': { retryable: false },
  'message.not_deletable': { retryable: false },
  'fork.invalid_point': { retryable: false },
  'rewind.invalid_point': { retryable: false },
  'rewind.no_checkpoint': { retryable: false },
  'rewind.conflict': { retryable: false },
  'handoff.failed': { retryable: false },
  'agent.no_lead': { retryable: false },
  /** A missing, expired or consumed receipt is unavailable (L14, R358). */
  'upload.not_found': { retryable: false },
  /** L02 §3.1: a run cancelled because the database was restored or imported (L06 §3.5). */
  'data.replaced': { retryable: false },
  /** L06 §4.1 row 11: a run stopped at a loop-limit or budget approval (L09 §5.12). */
  'limit.reached': { retryable: false },
  // L07 §6
  'context.message_too_large': { retryable: false },
  'context.prefix_too_large': { retryable: false },
  'context.window_exceeded': { retryable: false },
  // L08 §6
  'tool.invalid_input': { retryable: false },
  'tool.not_found': { retryable: false },
  'tool.unavailable': { retryable: false },
  'tool.timeout': { retryable: true },
  'tool.terminated': { retryable: false },
  'tool.stale_file': { retryable: false },
  'tool.edit_no_match': { retryable: false },
  'tool.edit_not_unique': { retryable: false },
  'tool.binary_file': { retryable: false },
  'tool.unsupported_content': { retryable: false },
  'tool.invalid_block': { retryable: false },
  'tool.invalid_href': { retryable: false },
  'tool.job_not_found': { retryable: false },
  'tool.call_not_found': { retryable: false },
  'tool.input_not_pending': { retryable: false },
  'tool.input_already_answered': { retryable: false },
  'tool.input_invalid': { retryable: false },
  'tool.too_many_calls': { retryable: false },
  'tool.too_many_pending_inputs': { retryable: false },
  'tool.secret_ref_not_accepted': { retryable: false },
  'tool.use_request_secret': { retryable: false },
  'tool.override_narrows_native': { retryable: false },
  'tool.name_conflict': { retryable: false },
  // L09 §6.1
  'guardrail.denied': { retryable: false },
  'guardrail.killed': { retryable: false },
  'guardrail.outside_scope': { retryable: false },
  'guardrail.denylisted_path': { retryable: false },
  'guardrail.invalid_path': { retryable: false },
  'guardrail.scope_race': { retryable: false },
  'guardrail.repeated_call': { retryable: false },
  'guardrail.unsandboxed_ack_required': { retryable: false },
  'approval.not_found': { retryable: false },
  'approval.already_resolved': { retryable: false },
  'approval.expired': { retryable: false },
  'approval.forbidden_principal': { retryable: false },
  'approval.invalid_answer': { retryable: false },
  'approval.always_not_offered': { retryable: false },
  'approval.not_expired': { retryable: false },
  /** Catalogued at M3, thrown from M9 (L23 computer use). */
  'approval.not_continuable': { retryable: false },
  'approval.injected_input': { retryable: false },
  'rule.invalid_matcher': { retryable: false },
  'rule.too_broad': { retryable: false },
  'rule.limit_reached': { retryable: false },
  'rule.not_pending': { retryable: false },
  'egress.invalid_host': { retryable: false },
  'egress.limit_reached': { retryable: false },
  'budget.out_of_range': { retryable: false },
  'budget.not_found': { retryable: false },
  'budget.seeded': { retryable: false },
  'limit.out_of_range': { retryable: false },
  // L03 §3.5 (net.guardedFetch, row MAC)
  'net.ssrf_blocked': { retryable: false },
  /** L03 §5.11: the guarded fetch could not reach the host (DNS, connect); M3 integration. */
  'net.unreachable': { retryable: true },
  'net.timeout': { retryable: true },
  'net.too_large': { retryable: false },
  'row_mac.invalid': { retryable: false },
  // L22 §3
  'status.too_many_subscribers': { retryable: true },
  // L10 §3.3 (adv-m3 renderer #12): the `agents.live` stream cap, like L22's.
  'agents.too_many_subscribers': { retryable: true },
  // L06 §6.3 (adv-m3 engine #12): recording a run's failure failed for a reason other than space.
  'db.write_failed': { retryable: false },
} as const satisfies Record<string, { retryable: boolean }>;
