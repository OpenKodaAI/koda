import { idSchema } from '@koda/contracts/schemas/ids';
import { permissionModeRank, type PermissionMode } from '@koda/contracts/entities/common';
import { ExternalRuntimeAcksSchema } from '@koda/contracts/entities/agent-parts';
import type { EnforcementView } from '@koda/contracts/entities/guardrails';
import {
  ENFORCEMENT_ROWS,
  type EnforcementRow,
  type EnforcementLevel,
  type EnforcementRowKey,
} from '@koda/contracts/entities/runtime';
import type { FullAccessRow } from '@koda/contracts/entities/runtime-access';
import { KodaError } from '../../kernel';
import type { PolicyFacts, RunCaps } from './ports';

export type MachineFacts = Omit<PolicyFacts, 'agentId' | 'externalAcks'>;
const weakness = { M: 0, O: 0, A: 1, N: 2 };
const ownConfig = new Set(['approval', 'cli_sandbox', 'egress', 'taint', 'mcp']);
const afterFact = new Set(['approval', 'scope', 'denylist', 'egress', 'taint']);
const external = new Set(['approval', 'scope', 'denylist']);
function approval(f: MachineFacts, mode: PermissionMode): EnforcementLevel {
  if (f.mediation === 'none' || f.runtime === 'acp') return 'N';
  if (f.runtime !== 'codex') return 'M';
  if (mode === 'plan') return 'O';
  return mode === 'ask' ? 'M' : 'N';
}
export function runtimeRows(f: MachineFacts, mode = f.mode): EnforcementRow[] {
  const acp = f.runtime === 'acp',
    codex = f.runtime === 'codex';
  const levels: Record<EnforcementRowKey, EnforcementLevel> = {
    approval: approval(f, mode),
    scope: 'N',
    denylist: 'N',
    cli_sandbox: codex || f.runtime === 'claude-cli' ? 'O' : 'N',
    koda_sandbox: f.sandboxed && !acp ? 'M' : 'N',
    egress: codex ? 'O' : 'N',
    taint: acp || f.mediation === 'none' ? 'N' : codex ? 'A' : 'M',
    loops: 'A',
    budgets: acp && !f.reportsUsage ? 'N' : 'A',
    redaction: 'N',
    env: 'M',
    mcp: f.bridge && !acp ? 'M' : 'N',
    kill: 'A',
  };
  return ENFORCEMENT_ROWS.map((guardrail) => {
    const own = f.systemLogin && ownConfig.has(guardrail);
    const level = own ? 'N' : f.verified?.includes(guardrail) ? 'M' : levels[guardrail];
    return {
      guardrail,
      level,
      noteKey: own ? 'own_config' : `runtime.guarantee.${guardrail}.${level}`,
    };
  });
}
export function uncoveredRows(wanted: FullAccessRow[], accepted: FullAccessRow[]) {
  return wanted.filter(
    (row) => !accepted.some((a) => a.key === row.key && weakness[a.letter] >= weakness[row.letter]),
  );
}
export const asRows = (rows: EnforcementRow[]) =>
  rows.map(({ guardrail: key, level: letter }) => ({ key, letter }));
export function fullRows(f: MachineFacts) {
  return runtimeRows(f, 'full-access').filter(
    ({ guardrail, level }) =>
      (level === 'N' && !['redaction', 'loops', 'kill', 'budgets'].includes(guardrail)) ||
      (level === 'A' && afterFact.has(guardrail)),
  );
}
export function machineView(f: MachineFacts, accepted: FullAccessRow[]) {
  const unenforced = fullRows(f);
  const uncovered = uncoveredRows(asRows(unenforced), accepted);
  return { ackVersion: f.ackVersion, ackRequired: uncovered.length > 0, uncovered, unenforced };
}
export function enforcement(f: PolicyFacts, accepted: FullAccessRow[]): EnforcementView {
  const externalRows = runtimeRows(f, 'ask').filter(
    (row) => external.has(row.guardrail) && weakness[row.level] > 0,
  );
  const acks = ExternalRuntimeAcksSchema.safeParse(f.externalAcks);
  const covered = acks.data?.some(
    (a) =>
      a.runtime === f.runtime &&
      a.targetKey === f.targetKey &&
      !uncoveredRows(asRows(externalRows), a.rows).length,
  );
  return {
    agentId: idSchema('agt').parse(f.agentId),
    runtime: f.runtime,
    target: f.targetKey,
    rows: runtimeRows(f),
    guarantee: f.runtime === 'acp' || f.mediation === 'none' ? 'minimal' : 'partial',
    fullAccess: machineView(f, accepted),
    external: { unenforced: externalRows, ackRequired: externalRows.length > 0 && !covered },
  };
}
/** Above `ask` these run commands without a word to Koda. */
const ownJudge = (f: MachineFacts) => f.runtime === 'codex' || f.runtime === 'acp';
/**
 * `decides` is the mode of the run, with which Koda answers each request. `mode` is the one that the
 * peer starts with. It is lower where the peer would not ask at all, and then Koda has to (R5844).
 */
function effective(f: PolicyFacts, caps: RunCaps, view: EnforcementView, integrityCap: boolean) {
  if (caps.external && view.external.ackRequired) throw new KodaError('runtime.blocked_by_policy');
  let decides = f.mode;
  function cap(limit: PermissionMode) {
    if (permissionModeRank(decides) > permissionModeRank(limit)) decides = limit;
  }
  if (view.fullAccess.ackRequired || caps.device || caps.unattended) cap('auto-edit');
  if (caps.external || integrityCap) cap('ask');
  // Nobody asks there and nobody sees what it does, so untrusted content ends its powers.
  if (f.mediation === 'none' && (decides !== 'full-access' || caps.tainted))
    return { mode: 'plan', decides: 'plan' } as const;
  // With Full access a person is there, and accepted that taint is not enforced.
  const each = ownJudge(f) && decides === 'auto-edit' && (caps.unattended || caps.tainted);
  return { mode: each ? 'ask' : decides, decides };
}

export function disposition(
  f: PolicyFacts,
  caps: RunCaps,
  accepted: FullAccessRow[],
  id: string | null,
  integrityCap: boolean,
) {
  const v = enforcement(f, accepted);
  const { mode, decides } = effective(f, caps, v, integrityCap);
  const notEnforced =
    mode === 'full-access' ? v.fullAccess.unenforced.map((row) => row.guardrail) : [];
  return {
    mode,
    decides,
    ackId: notEnforced.length ? id : null,
    notEnforced,
    view: mode === f.mode ? v : enforcement({ ...f, mode }, accepted),
  };
}
