import * as z from 'zod';
import { KodaError } from '../../kernel';
import { trackerLabels } from '../board';
import type { UpstreamIssue } from './ports';

/** What `task_source_links.filter` holds for Linear (L17 §2.2.1). */

const FilterSchema = z.strictObject({
  labels: z.array(z.string().min(1).max(100)).max(20).optional(),
  assignee: z.enum(['me', 'anyone']).optional(),
  stateTypes: z.array(z.string().min(1).max(40)).max(10).optional(),
});
export type LinearFilter = z.infer<typeof FilterSchema>;

export function filterOf(filter: string): LinearFilter {
  if (filter.trim() === '') return {};
  try {
    return FilterSchema.parse(JSON.parse(filter));
  } catch {
    throw new KodaError('tasks.invalid_filter');
  }
}

/** `me` is asked for only when the filter needs it. Null: nobody knows. */
export function passes(
  issue: UpstreamIssue,
  { labels, assignee, stateTypes }: LinearFilter,
  me: string | null,
): boolean {
  if (stateTypes?.length && !stateTypes.includes(issue.state.type)) return false;
  const own = new Set(trackerLabels(issue.labels));
  if (labels?.length && !trackerLabels(labels).some((name) => own.has(name))) return false;
  return assignee !== 'me' || (me !== null && issue.assignee?.id === me);
}
