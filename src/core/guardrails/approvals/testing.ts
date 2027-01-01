import type { ApprovalAnswer, ApprovalKind } from '@koda/contracts/entities/approval';
import type { GuardrailLimits } from '@koda/contracts/entities/guardrails';
import type { Db, WriteTx } from '../../db';
import type { Decision } from '../ports';
import type {
  AnswerEffect,
  ApprovalCalls,
  ApprovalLog,
  ApprovalRules,
  ApprovalRuns,
  BudgetExtension,
  CallDenial,
  CallInfo,
  KillState,
  PreparedRule,
  RunFacts,
  VaultGate,
} from './ports';

/**
 * Test-only fakes of the ports approvals consume (S's run transitions and session log, T's call
 * side, G's rule store, the vault and the kill switch) and a seeder for the rows the `approvals`
 * foreign keys need. Reached only from `*.test.ts`.
 */

export const TEST_LIMITS: GuardrailLimits = {
  attendedMinutes: 1440,
  unattendedMinutes: 30,
  remoteCallMinutes: 5,
  unattendedWallMinutes: 60,
  identicalCalls: 3,
  repeatedCallResults: 3,
  consecutiveFailures: 10,
};

const DIGEST = 'a'.repeat(64);

/** A well-formed id (`<prefix>_` + 26 ULID characters) for test rows. */
export const tid = (prefix: string, n: number): string =>
  `${prefix}_${String(n).padStart(26, '0')}`;
export const AGENT = tid('agt', 1);
export const CONVERSATION = tid('cnv', 1);
export const SESSION = tid('ses', 1);
export const DEVICE = `device:${tid('dev', 1)}` as const;

/** Agent `agt_1`, conversation `cnv_1`, session `ses_1`; `seedRun` adds runs and their calls. */
export function seedBase(db: Db): void {
  db.write((tx) => {
    tx.conn
      .prepare(
        `insert into agents (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue, output_dir, sort_key, created_at, updated_at)
         values (?, 'Ada', 'ada', 'Writer', 's', 'bean', 'fog', '/out', 1, 0, 0)`,
      )
      .run(AGENT);
    tx.conn
      .prepare(
        `insert into conversations (id, kind, title, lead_agent_id, created_at, updated_at)
         values (?, 'dm', 'Ada', ?, 0, 0)`,
      )
      .run(CONVERSATION, AGENT);
    tx.conn
      .prepare(
        `insert into sessions (id, conversation_id, opened_reason, seed, created_at)
         values (?, ?, 'new', 'empty', 0)`,
      )
      .run(SESSION, CONVERSATION);
  });
}

let queueOrd = 0;

/** A `runs` row and one `steps` + `tool_calls` row per step id. */
export function seedRun(db: Db, runId: string, stepIds: readonly string[] = []): void {
  db.write((tx) => {
    queueOrd += 1;
    tx.conn
      .prepare(
        `insert into runs (id, session_id, conversation_id, agent_id, trigger, initiating_principal,
           queue_ord, runtime, model_id, provider_connection_id, effort, permission_mode,
           root_run_id, queued_at, updated_at)
         values (?, ?, ?, ?, 'user', 'local-desktop', ?, 'native', 'prv_1:m',
           'prv_1', 'medium', 'ask', ?, 0, 0)`,
      )
      .run(runId, SESSION, CONVERSATION, AGENT, queueOrd, runId);
    stepIds.forEach((stepId, i) => {
      tx.conn
        .prepare(
          `insert into steps (id, run_id, session_id, ord, kind, status, created_at)
           values (?, ?, ?, ?, 'tool', 'awaiting_approval', 0)`,
        )
        .run(stepId, runId, SESSION, i);
      tx.conn
        .prepare(
          `insert into tool_calls (step_id, run_id, session_id, agent_id, tool_name, args_json,
             args_digest, classes, status, view_kind, requested_at)
           values (?, ?, ?, ?, 'send_email', '{}', ?, '["send"]', 'awaiting_approval', 'generic', 0)`,
        )
        .run(stepId, runId, SESSION, AGENT, DIGEST);
    });
  });
}

export type RunEvent =
  | { type: 'expired'; runId: string; approvalId: string; kind: ApprovalKind }
  | {
      type: 'answered';
      runId: string;
      approvalId: string;
      answer: ApprovalAnswer;
      effect: AnswerEffect;
    }
  | { type: 'retried'; runId: string; outcome: string; approvalId?: string }
  | { type: 'continuedWithout'; runId: string; approvalId: string };

/** S as approvals see it: run facts plus the L06 rows applied to an in-memory status. */
export function fakeRuns() {
  const runs = new Map<string, RunFacts>();
  const log: RunEvent[] = [];
  const set = (id: string, status: string, holdReason: string | null) => {
    const run = runs.get(id);
    if (run) runs.set(id, { ...run, status, holdReason });
  };
  const port: ApprovalRuns & {
    add(id: string, fields?: Partial<RunFacts>): RunFacts;
    get(id: string): RunFacts | undefined;
    log: RunEvent[];
  } = {
    log,
    add(id, fields = {}) {
      const run: RunFacts = {
        id,
        rootRunId: id,
        sessionId: SESSION,
        conversationId: CONVERSATION,
        agentId: AGENT,
        unattended: false,
        runtime: 'native',
        status: 'waiting_approval',
        holdReason: null,
        ...fields,
      };
      runs.set(id, run);
      return run;
    },
    get: (id) => runs.get(id),
    facts: (id) => runs.get(id),
    expired(runId, approval) {
      log.push({ type: 'expired', runId, approvalId: approval.id, kind: approval.kind });
      // L09 kill-switch invariant: a paused run stays paused.
      if (runs.get(runId)?.status !== 'paused') set(runId, 'held', 'approval-expired');
    },
    answered(runId, approval, effect) {
      log.push({
        type: 'answered',
        runId,
        approvalId: approval.id,
        answer: approval.answer,
        effect,
      });
      if (runs.get(runId)?.status === 'paused') return;
      set(runId, effect === 'stop' ? 'cancelled' : 'running', null);
    },
    retried(runId, outcome) {
      log.push({
        type: 'retried',
        runId,
        outcome: outcome.kind,
        ...(outcome.kind === 'waiting_approval' ? { approvalId: outcome.approvalId } : {}),
      });
      if (runs.get(runId)?.status === 'paused') return;
      set(runId, outcome.kind, null);
    },
    continuedWithout(runId, approvalId) {
      log.push({ type: 'continuedWithout', runId, approvalId });
      set(runId, 'queued', null);
    },
  };
  return port;
}

export type CallEvent =
  | { stepId: string; kind: 'allow' }
  | { stepId: string; kind: 'deny'; reason: CallDenial }
  | { stepId: string; kind: 'resolve'; resolution: string };

/** T's call side: call info per step, the settle log and a scripted `decide` for Retry. */
export function fakeCalls() {
  const info = new Map<string, CallInfo>();
  const decisions = new Map<string, Decision>();
  const log: CallEvent[] = [];
  const port: ApprovalCalls & {
    setInfo(stepId: string, fields?: Partial<CallInfo>): void;
    decideNext(
      stepId: string,
      decision: Decision['decision'],
      reasonCodes?: Decision['reasonCodes'],
    ): void;
    log: CallEvent[];
  } = {
    log,
    setInfo(stepId, fields = {}) {
      info.set(stepId, {
        status: 'awaiting_approval',
        argsDigest: DIGEST,
        executor: 'koda',
        classes: ['send'],
        ...fields,
      });
    },
    decideNext(stepId, decision, reasonCodes = ['mode_ask']) {
      decisions.set(stepId, {
        decision,
        reasonCodes,
        effectiveMode: 'ask',
        taint: 'clean',
        ruleId: null,
        details: decision === 'ask' ? { rows: [], external: false, global: false } : null,
      });
    },
    info: (stepId) => info.get(stepId),
    settle(stepId, outcome) {
      log.push(
        outcome.kind === 'allow'
          ? { stepId, kind: 'allow' }
          : { stepId, kind: 'deny', reason: outcome.reason },
      );
      const current = info.get(stepId);
      if (current)
        info.set(stepId, { ...current, status: outcome.kind === 'allow' ? 'running' : 'denied' });
    },
    resolveUnknown(stepId, resolution) {
      log.push({ stepId, kind: 'resolve', resolution });
    },
    decideAgain: (stepId) => decisions.get(stepId),
  };
  return port;
}

/** G's rule store: counts prepared and committed rules; `available = false` mimics a lock. */
export function fakeRules() {
  const committed: { approvalId: string; status: string; id: string }[] = [];
  const state = { available: true, n: 0 };
  const port: ApprovalRules & { committed: typeof committed; state: typeof state } = {
    committed,
    state,
    prepare({ rule, approvalId, principal, status }) {
      if (!state.available) return Promise.resolve(null);
      const prepared: PreparedRule = {
        commit(tx: WriteTx) {
          state.n += 1;
          const id = tid('rul', state.n);
          tx.conn
            .prepare(
              `insert into guardrail_rules (id, effect, matcher, status, source, approval_id, created_by, created_at)
               values (?, ?, ?, ?, 'approval', ?, ?, 0)`,
            )
            .run(id, rule.effect, JSON.stringify(rule.matcher), status, approvalId, principal);
          committed.push({ approvalId, status, id });
          return id;
        },
      };
      return Promise.resolve(prepared);
    },
  };
  return port;
}

export function fakeLog() {
  const lines: { sessionId: string; type: string; approvalId: string }[] = [];
  const port: ApprovalLog & { lines: typeof lines } = {
    lines,
    append(sessionId, event) {
      lines.push({ sessionId, type: event.type, approvalId: event.approvalId });
    },
  };
  return port;
}

export function fakeVault(unlocked = true) {
  const state = { unlocked };
  const port: VaultGate & { state: typeof state } = { state, unlocked: () => state.unlocked };
  return port;
}

export function fakeKill() {
  const state = { engaged: false };
  const port: KillState & { state: typeof state } = { state, isEngaged: () => state.engaged };
  return port;
}

export function fakeBudgetExtension() {
  const extended: string[] = [];
  const port: BudgetExtension & { extended: string[] } = {
    extended,
    extendRun(run) {
      extended.push(run.rootRunId);
    },
  };
  return port;
}
