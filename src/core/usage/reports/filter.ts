import type { ReportRange } from './range';
import type { UsageFilter } from '../reads/tally';

/** A report that is not ready after this long fails (L21 §6). */
export const REPORT_TIMEOUT_MS = 5_000;
export const EXPORT_TIMEOUT_MS = 120_000;

export interface ReportQuery {
  range: ReportRange;
  agentId?: string | undefined;
  modelId?: string | undefined;
  projectId?: string | undefined;
}

/** The filter of a report as columns of the ledger. */
export function filterOf({ agentId, modelId, projectId }: Omit<ReportQuery, 'range'>) {
  const filter: UsageFilter = {};
  if (agentId !== undefined) filter.agent_id = agentId;
  if (modelId !== undefined) filter.model_id = modelId;
  if (projectId !== undefined) filter.project_id = projectId;
  return filter;
}
