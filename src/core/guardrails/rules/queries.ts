import type { GuardrailRule, RuleMatcher } from '@koda/contracts/entities/guardrails';
import type { Db } from '../../db';
import type { CompiledRule } from '../decide/types';
import type { CoveredRows } from '../ports';
import { decodeCursor, pageOf } from '../store/cursor';
import { canonicalBytes, RULE_COLUMNS } from './covered';
import { view, type RuleRow } from './view';

/** Read side of `guardrail_rules`: the `guardrails.rules` page and the set `decide` evaluates. */

const PAGE = 500;

export function listRules(
  db: Db,
  filter: {
    agentId?: string | undefined;
    automationId?: string | undefined;
    cursor?: string | undefined;
  },
) {
  const after = filter.cursor ? decodeCursor(filter.cursor) : null;
  const rows = db.conn
    .prepare(
      `SELECT * FROM guardrail_rules
       WHERE (@agent IS NULL OR agent_id = @agent) AND (@automation IS NULL OR automation_id = @automation)
         AND (@at IS NULL OR created_at > @at OR (created_at = @at AND id > @id))
       ORDER BY created_at, id LIMIT @limit`,
    )
    .all({
      agent: filter.agentId ?? null,
      automation: filter.automationId ?? null,
      at: after?.[0] ?? null,
      id: after?.[1] ?? null,
      limit: PAGE + 1,
    }) as RuleRow[];
  return pageOf(rows, PAGE, view, (r) => [r.created_at, r.id]);
}

const revoked = (db: Db, id: string): boolean =>
  db.conn
    .prepare(
      "SELECT 1 FROM guardrail_narrowings WHERE tbl = 'guardrail_rules' AND row_key = ? AND col = '*'",
    )
    .get(id) !== undefined;

/**
 * Rules `decide` evaluates for an agent's run (agent-scoped and global): every active, enabled
 * `ask` rule; `allow` rules only while unlocked, with a verifying `mac` and not revoked (§5.19).
 */
function applying(
  db: Db,
  covered: CoveredRows,
  agentId: string,
  /** The run's automation; an automation-scoped rule applies only to its runs (§5.14; #25). */
  automationId: string | null = null,
): RuleRow[] {
  const rows = db.conn
    .prepare(
      `SELECT * FROM guardrail_rules WHERE enabled = 1 AND status = 'active'
         AND (agent_id IS NULL OR agent_id = ?)
         AND (automation_id IS NULL OR automation_id = ?) ORDER BY created_at, id`,
    )
    .all(agentId, automationId ?? '') as RuleRow[];
  const unlocked = covered.unlocked();
  // An `ask` rule deleted after the load keeps applying until the load restores it (N9).
  const missing = covered.missing?.('guardrail_rules') ?? [];
  const replaced = new Set(missing.map((r) => r.id));
  const deleted = missing
    .map((r) => ({ ...r, mac: 'unsigned' }) as unknown as RuleRow)
    .filter(
      (r) =>
        r.effect === 'ask' &&
        r.enabled === 1 &&
        r.status === 'active' &&
        (r.agent_id === null || r.agent_id === agentId) &&
        (r.automation_id === null || r.automation_id === (automationId ?? '')),
    );
  return [...rows.filter((row) => !replaced.has(row.id)), ...deleted].filter((row) => {
    if (row.effect === 'ask') return true;
    if (!unlocked || row.mac === 'unsigned' || revoked(db, row.id)) return false;
    return covered.verify('guardrail_rules', row.id, canonicalBytes(RULE_COLUMNS, row), row.mac);
  });
}

export const compiledRules = (...args: Parameters<typeof applying>): CompiledRule[] =>
  applying(...args).map((row) => ({
    id: row.id,
    effect: row.effect,
    matcher: JSON.parse(row.matcher) as RuleMatcher,
    toolName: row.tool_name,
    appliesUnattended: row.applies_unattended === 1,
    ofAutomation: row.automation_id !== null,
  }));

/** The same rules as a person sees them: what a host decides with (§5.20). */
export const snapshotRules = (...args: Parameters<typeof applying>): GuardrailRule[] =>
  applying(...args).map(view);
