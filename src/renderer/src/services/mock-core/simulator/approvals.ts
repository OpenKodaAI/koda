import type { Approval, ApprovalAnswer } from '@koda/contracts/entities/approval';
import type { RunView } from '@koda/contracts/entities/session';
import type { DecisionExplain } from '@koda/contracts/entities/guardrails';
import type { MockPolicy } from '../policy';
import { fail, type MockKernel } from '../kernel';

/** What a scripted tool call asks about. */
export interface ApprovalRequest {
  run: RunView;
  decision: DecisionExplain;
  classes: Approval['classes'];
  messageId: Approval['messageId'];
  stepId: NonNullable<Approval['stepId']>;
  toolName: string;
  target: string | null;
  /** "Allow for this session" is a possible answer (L23 §5.5). */
  sessionOffered?: boolean;
  /** The question before a session of the screen or before a fill on a host: yes or no. */
  ownRows?: Approval['details']['rows'];
}

/**
 * Approvals of the mock Core (L09 §4, §5.8 at M3): one per asking tool call of a scripted run.
 * Answers are idempotent per `(approvalId, answer)`; a different second answer is
 * `approval.already_resolved` (L09 AC 15). Approvals publish under `guardrails` (Q18).
 */
export class MockApprovals {
  private readonly rows = new Map<string, Approval>();
  private readonly deadlines = new Map<
    string,
    { timer: unknown; expire: () => void; settle: (approval: Approval) => void }
  >();

  constructor(
    private readonly kernel: MockKernel,
    private readonly policy: MockPolicy,
  ) {}

  /** Approvals publish under `guardrails` (Q18); the needs-you rows they feed under `inbox`. */
  private changed(): void {
    this.kernel.change('guardrails', null);
    this.kernel.change('inbox', null);
  }

  /** Newest request first, as `approvals.list` answers. */
  list(): Approval[] {
    return [...this.rows.values()].sort(
      (a, b) => Date.parse(b.requestedAt) - Date.parse(a.requestedAt) || (a.id < b.id ? 1 : -1),
    );
  }

  /** The requests the demo starts with. They belong to no run, and nothing expires them. */
  seed(rows: readonly Approval[]): void {
    for (const row of rows) this.rows.set(row.id, row);
  }

  get(id: string): Approval {
    const row = this.rows.get(id);
    if (!row) fail('approval.not_found', id);
    return row;
  }

  pendingFor(runId: string): Approval | undefined {
    return this.list().find(
      (row) => row.runId === runId && row.blocking && row.state === 'pending',
    );
  }

  private disarm(id: string) {
    const deadline = this.deadlines.get(id);
    if (!deadline) return;
    this.kernel.timers.clearTimeout(deadline.timer);
    this.deadlines.delete(id);
  }

  dispose() {
    for (const id of this.deadlines.keys()) this.disarm(id);
  }

  /** Each held run replaces its pending approval with a single expiry notice (L25 §5.13). */
  visible(runs: readonly RunView[]): Approval[] {
    const held = new Set(
      runs
        .filter((run) => run.state === 'held' && run.holdReason === 'approval-expired')
        .map((run) => run.id),
    );
    const pending: Approval[] = [];
    const latest = new Map<string, Approval>();
    for (const row of this.rows.values()) {
      if (row.state === 'pending') pending.push(row);
      if (row.blocking && row.state === 'expired' && row.runId && held.has(row.runId))
        latest.set(row.runId, row);
    }
    return [...pending, ...latest.values()];
  }

  create(request: ApprovalRequest, onExpiry: (expired: Approval) => void): Approval {
    const { classes, ownRows } = request;
    const always = !ownRows && request.decision.alwaysOffered && !classes.includes('spend');
    return this.raise(
      request.run,
      request.messageId,
      {
        kind: 'tool',
        blocking: true,
        stepId: request.stepId,
        toolName: request.toolName,
        classes,
        reasonCodes: request.decision.reasons,
        target: request.target,
        details: {
          rows:
            ownRows ??
            (request.target
              ? [{ labelKey: 'approvals.detail.target', value: request.target }]
              : []),
          external: false,
          global: false,
        },
        options: [
          'allow-once',
          ...(request.sessionOffered ? ['allow-session' as const] : []),
          ...(always ? ['always-allow' as const] : []),
          'deny',
        ],
        alwaysOffered: always,
        proposedRule: request.decision.proposedRule ?? null,
      },
      (row) => {
        if (row.state === 'expired') onExpiry(row);
      },
    );
  }

  createMemory(
    run: RunView,
    messageId: Approval['messageId'],
    rows: Approval['details']['rows'],
    reasonCodes: Approval['reasonCodes'],
    settle: (row: Approval) => void,
  ): Approval {
    return this.raise(
      run,
      messageId,
      {
        kind: 'memory.write',
        blocking: false,
        stepId: null,
        toolName: 'remember',
        classes: ['write'],
        reasonCodes,
        target: null,
        details: { rows, external: false, global: false },
        options: ['allow-once', 'deny'],
        alwaysOffered: false,
        proposedRule: null,
      },
      settle,
    );
  }

  supersede(id: string): void {
    const row = this.get(id);
    if (row.state !== 'pending' || row.kind !== 'memory.write') return;
    this.disarm(id);
    this.rows.set(id, { ...row, state: 'cancelled', resolutionReason: 'superseded' });
    this.changed();
  }

  private raise(
    run: RunView,
    messageId: Approval['messageId'],
    fields: Pick<
      Approval,
      | 'kind'
      | 'blocking'
      | 'stepId'
      | 'toolName'
      | 'classes'
      | 'reasonCodes'
      | 'target'
      | 'details'
      | 'options'
      | 'alwaysOffered'
      | 'proposedRule'
    >,
    settle: (row: Approval) => void,
  ): Approval {
    const lifetime = this.policy.limits.attendedMinutes * 60_000;
    const approval: Approval = {
      ...fields,
      id: this.kernel.newId('apr'),
      state: 'pending',
      answerableBy: 'any',
      runId: run.id,
      sessionId: run.sessionId,
      conversationId: run.conversationId,
      messageId,
      agentId: run.agentId,
      unattended: false,
      requestedAt: this.kernel.iso(),
      expiresAt: new Date(this.kernel.now() + lifetime).toISOString(),
      answeredAt: null,
      answeredBy: null,
      answer: null,
      resolutionReason: null,
      ruleId: null,
    };
    this.rows.set(approval.id, approval);
    const expire = () => {
      if (this.get(approval.id).state !== 'pending') return;
      this.disarm(approval.id);
      const expired: Approval = { ...approval, state: 'expired', resolutionReason: 'expired' };
      this.rows.set(approval.id, expired);
      settle(expired);
      this.changed();
    };
    this.deadlines.set(approval.id, {
      timer: this.kernel.timers.setTimeout(expire, lifetime),
      expire,
      settle,
    });
    this.changed();
    return approval;
  }

  /**
   * Records an answer. Returns `changed: false` for a repeat of the same answer; a different
   * answer to a resolved approval fails `approval.already_resolved`.
   */
  answer(
    id: string,
    answer: ApprovalAnswer,
    save: (proposal: NonNullable<Approval['proposedRule']>) => Approval['ruleId'],
  ): { approval: Approval; changed: boolean } {
    const row = this.get(id);
    // A late timer must not allow a click received after the deadline.
    if (
      row.state === 'pending' &&
      row.expiresAt &&
      Date.parse(row.expiresAt) <= this.kernel.now()
    ) {
      this.deadlines.get(row.id)?.expire();
      fail('approval.expired', id);
    }
    if (row.state === 'expired') fail('approval.expired', id);
    if (row.state === 'answered' && row.answer === answer) return { approval: row, changed: false };
    if (row.state !== 'pending') fail('approval.already_resolved', id);
    if (!row.options.includes(answer)) fail('approval.invalid_answer', answer);
    const next: Approval = {
      ...row,
      state: 'answered',
      answer,
      ruleId: answer === 'always-allow' && row.proposedRule ? save(row.proposedRule) : null,
      answeredAt: this.kernel.iso(),
      answeredBy: 'local-desktop' as Approval['answeredBy'],
      resolutionReason: 'answered',
    };
    this.deadlines.get(id)?.settle(next);
    this.disarm(id);
    this.rows.set(id, next);
    this.changed();
    return { approval: next, changed: true };
  }

  /** A stopped run takes its pending approvals with it (`run_stopped`). */
  cancelFor(runId: string): void {
    let changed = false;
    for (const row of this.rows.values()) {
      if (row.runId !== runId || row.state !== 'pending') continue;
      const next: Approval = { ...row, state: 'cancelled', resolutionReason: 'run_stopped' };
      this.deadlines.get(row.id)?.settle(next);
      this.disarm(row.id);
      this.rows.set(row.id, next);
      changed = true;
    }
    if (changed) this.changed();
  }
}
