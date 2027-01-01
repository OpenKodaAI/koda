import type { CoveredEntryShape, CoveredValue } from '@koda/contracts/security/covered-rows';

/**
 * G's covered-row registrations (L03 §5.14, L09 §5.19) and the canonical bytes its writes sign.
 * An `allow` rule grants by existing: a failing one is removed. An `ask` rule only narrows: it is
 * kept. A user egress host is removed; a default one is reset to its seed.
 */

export const RULE_COLUMNS = [
  'id',
  'agent_id',
  'automation_id',
  'effect',
  'matcher',
  'tool_name',
  'applies_unattended',
  'status',
  'enabled',
] as const;

export const EGRESS_COLUMNS = ['host', 'class', 'scope', 'scope_id', 'source'] as const;

type RuleRow = Record<(typeof RULE_COLUMNS)[number], CoveredValue>;
type EgressRow = Record<(typeof EGRESS_COLUMNS)[number], CoveredValue>;

/** JSON of the covered values in column order: the bytes the MAC covers. */
export function canonicalBytes<R extends object>(columns: readonly string[], row: R): Buffer {
  const values = row as Readonly<Record<string, unknown>>;
  return Buffer.from(JSON.stringify(columns.map((c) => values[c] ?? null)), 'utf8');
}

const stricterRuleValue = (column: string, a: CoveredValue, b: CoveredValue): CoveredValue => {
  if (column === 'effect') return a === 'ask' || b === 'ask' ? 'ask' : a;
  if (column === 'enabled' || column === 'applies_unattended')
    return Math.min(Number(a), Number(b));
  return a;
};

export const GUARDRAIL_RULES_COVERED: CoveredEntryShape<RuleRow> = {
  table: 'guardrail_rules',
  owner: 'L09 §2.1',
  key: ['id'],
  columns: RULE_COLUMNS,
  kind: 'grant',
  narrower: stricterRuleValue,
  sanitize: (found) =>
    found.effect === 'ask'
      ? { action: 'kept_narrower', row: found }
      : { action: 'removed', row: null },
};

export const EGRESS_HOSTS_COVERED: CoveredEntryShape<EgressRow> = {
  table: 'egress_hosts',
  owner: 'L09 §5.11',
  key: ['host', 'scope', 'scope_id'],
  columns: EGRESS_COLUMNS,
  kind: 'grant',
  narrower: (column, a, b) =>
    column === 'class' && (a === 'fetch-only' || b === 'fetch-only') ? 'fetch-only' : a,
  sanitize: (found) =>
    found.source === 'default'
      ? { action: 'reset_to_default', row: { ...found, class: 'fetch-only' } }
      : { action: 'removed', row: null },
};

export const egressKey = (host: string, scope: string, scopeId: string | null): string =>
  `${host}|${scope}|${scopeId ?? ''}`;
