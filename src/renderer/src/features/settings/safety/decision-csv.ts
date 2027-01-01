import type { OutputOf } from '@/services';
import { pagedCsv } from '../lib/paged-csv';

type Page = OutputOf<'guardrails.audit'>;
type Row = Page['items'][number];

/** The names stay the same in every language, as those of the usage file do (L21 §7). */
const COLUMNS: Record<string, (row: Row) => string> = {
  id: ({ id }) => String(id),
  time: ({ at }) => at,
  decision: ({ decision }) => decision,
  reasons: ({ reasonCodes }) => reasonCodes.join(' '),
  tool: ({ toolName }) => toolName,
  classes: ({ classes }) => classes.join(' '),
  mode: ({ effectiveMode }) => effectiveMode,
  taint: ({ taintState }) => taintState,
  unattended: ({ unattended }) => String(unattended),
  principal: ({ principal }) => principal,
  agent_id: ({ agentId }) => agentId,
  run_id: ({ runId }) => runId,
  step_id: ({ stepId }) => stepId ?? '',
  rule_id: ({ ruleId }) => ruleId ?? '',
  approval_id: ({ approvalId }) => approvalId ?? '',
};

/** The whole decision log, the newest first. It holds a digest of the arguments, never them. */
export const decisionCsv = (read: (cursor: string | undefined) => Promise<Page>) =>
  pagedCsv(COLUMNS, read);
