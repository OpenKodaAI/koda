import type { GuardrailRule, RuleMatcher } from '@koda/contracts/entities/guardrails';
import type { Id } from '@koda/contracts/ids';
import { keyText } from '@koda/contracts/text';
import { toIso } from '../../kernel';

/** A `guardrail_rules` row and its `RuleView` (L09 §3.1; preview keys are renderer strings). */

export interface RuleRow {
  id: string;
  agent_id: string | null;
  automation_id: string | null;
  effect: 'allow' | 'ask';
  matcher: string;
  tool_name: string | null;
  applies_unattended: number;
  status: 'active' | 'pending_confirmation' | 'invalid';
  source: 'approval' | 'settings' | 'automation_editor';
  enabled: number;
  match_count: number;
  last_matched_at: number | null;
  created_at: number;
  mac: string;
}

export type RuleSource = RuleRow['source'];

function preview(m: RuleMatcher, toolName: string | null) {
  switch (m.kind) {
    case 'command':
      return keyText('guardrails.rule.preview.command', {
        program: m.program,
        args: m.args.join(' '),
        rest: m.rest,
      });
    case 'literal_path':
      return keyText(
        m.scope === 'file' ? 'guardrails.rule.preview.file' : 'guardrails.rule.preview.directory',
        { path: m.path, access: m.access },
      );
    case 'path':
      return keyText('guardrails.rule.preview.path', { glob: m.glob, access: m.access });
    case 'host':
      return keyText('guardrails.rule.preview.host', { host: m.host });
    case 'recipient':
      return keyText('guardrails.rule.preview.recipient', { target: m.target });
    case 'tool':
      return keyText('guardrails.rule.preview.tool', { toolName: toolName ?? '' });
  }
}

export function view(row: RuleRow): GuardrailRule {
  const matcher = JSON.parse(row.matcher) as RuleMatcher;
  return {
    id: row.id as Id<'rul'>,
    agentId: row.agent_id as Id<'agt'> | null,
    automationId: row.automation_id as Id<'aut'> | Id<'rtn'> | null,
    effect: row.effect,
    matcher,
    toolName: row.tool_name,
    appliesUnattended: row.applies_unattended === 1,
    status: row.status,
    source: row.source,
    enabled: row.enabled === 1,
    matchCount: row.match_count,
    lastMatchedAt: row.last_matched_at === null ? null : toIso(row.last_matched_at),
    createdAt: toIso(row.created_at),
    preview: preview(matcher, row.tool_name),
  };
}
