import type { ProcedureMeta } from './procedure-meta';
import type { reportsContract, usageReportsContract } from './rpc/reports';

/** Metadata of the M8 procedures (L21 §3, L22 §3.2, L01 §3.2). Zod-free. */

const version = { since: '0.9', sensitive: false } as const;
const report = {
  ...version,
  kind: 'query',
  access: 'remote-allowed',
  scope: 'read',
  heavy: true,
  topics: () => ['usage'],
} as const;
const local = { ...version, kind: 'command', access: 'local-only' } as const;
const manage = {
  ...version,
  kind: 'command',
  access: 'remote-allowed',
  scope: 'manage',
  idempotent: true,
  maxInputBytes: 4_096,
} as const;

type Paths =
  | `reports.${keyof typeof reportsContract}`
  | `usage.${keyof typeof usageReportsContract}`
  | 'status.syncNow'
  | 'status.openPort'
  | 'status.processes';

export const reportMeta = {
  /** The names and plans of connections and the monthly budget are part of the report. */
  'reports.usage': { ...report, topics: () => ['usage', 'providers', 'guardrails'] },
  'reports.series': report,
  'reports.sessions': report,
  'reports.sessionSteps': report,
  'reports.limits': { ...report, heavy: false, topics: () => ['usage', 'providers'] },
  /** A command, because it stores the file. It may read every row of 90 days. */
  'reports.export': { ...local, timeoutMs: 120_000 },
  'usage.agentStats': report,
  'usage.costOf': report,
  'usage.setAlertRule': manage,
  'status.syncNow': manage,
  'status.openPort': { ...local, maxInputBytes: 4_096 },
  'status.processes': { ...version, kind: 'query', access: 'local-only' },
} as const satisfies Record<Paths, ProcedureMeta>;
