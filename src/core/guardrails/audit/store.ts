import type {
  DecisionAuditRow,
  EffectiveMode,
  ReasonCode,
  TaintState,
} from '@koda/contracts/entities/guardrails';
import type { ToolClass } from '@koda/contracts/entities/tool';
import type { Id } from '@koda/contracts/ids';
import type { Principal } from '@koda/contracts/principal';
import type { Db, WriteTx } from '../../db';
import { toIso } from '../../kernel';
import { decodeCursor, pageOf } from '../store/cursor';

/**
 * `guardrail_decisions` (L09 §5.17): one row per executed tool call, written in the call's start
 * transaction (AC 33). Only the args digest is stored, never the args. Rows older than
 * `guardrails.auditRetentionDays` are pruned.
 */

const PAGE = 500;
const DAY_MS = 86_400_000;

export interface AuditInput {
  runId: string;
  stepId: string | null;
  agentId: string;
  principal: Principal;
  toolName: string;
  classes: readonly ToolClass[];
  effectiveMode: EffectiveMode;
  taint: TaintState;
  unattended: boolean;
  decision: 'allow' | 'ask' | 'deny';
  reasons: readonly ReasonCode[];
  ruleId: string | null;
  approvalId: string | null;
  argsDigest: string;
}

interface AuditRow {
  id: number;
  at: number;
  run_id: string;
  step_id: string | null;
  agent_id: string;
  principal: string;
  tool_name: string;
  classes: string;
  effective_mode: EffectiveMode;
  taint_state: TaintState;
  unattended: number;
  decision: 'allow' | 'ask' | 'deny';
  reason_codes: string;
  rule_id: string | null;
  approval_id: string | null;
}

const view = (row: AuditRow): DecisionAuditRow => ({
  id: row.id,
  at: toIso(row.at),
  runId: row.run_id as Id<'run'>,
  stepId: row.step_id as Id<'stp'> | null,
  agentId: row.agent_id as Id<'agt'>,
  principal: row.principal as Principal,
  toolName: row.tool_name,
  classes: JSON.parse(row.classes) as ToolClass[],
  effectiveMode: row.effective_mode,
  taintState: row.taint_state,
  unattended: row.unattended === 1,
  decision: row.decision,
  reasonCodes: JSON.parse(row.reason_codes) as ReasonCode[],
  ruleId: row.rule_id as Id<'rul'> | null,
  approvalId: row.approval_id as Id<'apr'> | null,
});

export interface AuditFilter {
  runId?: string | undefined;
  agentId?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  cursor?: string | undefined;
}

export function createAuditStore(db: Db) {
  return {
    record(tx: WriteTx, input: AuditInput, at: number): number {
      const result = tx.conn
        .prepare(
          `INSERT INTO guardrail_decisions (at, run_id, step_id, agent_id, principal, tool_name, classes,
             effective_mode, taint_state, unattended, decision, reason_codes, rule_id, approval_id, args_digest)
           VALUES (@at, @runId, @stepId, @agentId, @principal, @toolName, @classes, @effectiveMode, @taint,
             @unattended, @decision, @reasons, @ruleId, @approvalId, @argsDigest)`,
        )
        .run({
          ...input,
          at,
          classes: JSON.stringify(input.classes),
          reasons: JSON.stringify(input.reasons),
          unattended: input.unattended ? 1 : 0,
        });
      return Number(result.lastInsertRowid);
    },

    /** Newest first. */
    list(filter: AuditFilter) {
      const after = filter.cursor ? decodeCursor(filter.cursor) : null;
      const rows = db.conn
        .prepare(
          `SELECT * FROM guardrail_decisions
           WHERE (@run IS NULL OR run_id = @run) AND (@agent IS NULL OR agent_id = @agent)
             AND (@from IS NULL OR at >= @from) AND (@to IS NULL OR at <= @to)
             AND (@after IS NULL OR id < @after)
           ORDER BY id DESC LIMIT @limit`,
        )
        .all({
          run: filter.runId ?? null,
          agent: filter.agentId ?? null,
          from: filter.from ? Date.parse(filter.from) : null,
          to: filter.to ? Date.parse(filter.to) : null,
          after: after?.[0] ?? null,
          limit: PAGE + 1,
        }) as AuditRow[];
      return pageOf(rows, PAGE, view, (r) => [r.id, r.run_id]);
    },

    prune(now: number, retentionDays: number): number {
      return db.write(
        (tx) =>
          tx.conn
            .prepare('DELETE FROM guardrail_decisions WHERE at < ?')
            .run(now - retentionDays * DAY_MS).changes,
      );
    },
  };
}

export type AuditStore = ReturnType<typeof createAuditStore>;
