import type { IssueView } from '@koda/contracts/entities/forge';
import type { MockContext } from '../handlers/types';
import { applyChange, SYSTEM } from './change';
import { normalizeLabel } from './labels';
import { newRow } from './new-row';
import type { MockWork, TaskRow } from './rows';

/** Forge issues as tasks (L17 §5.10.2): one import, which starts nothing. */

const COMMENTS = 20;

export const issueRef = (repoId: string, number: number) => `${repoId}#${number}`;

export const importedIssue = (work: MockWork, repoId: string, number: number) =>
  work.rows.find((row) => row.issue === issueRef(repoId, number));

export function importIssue(ctx: MockContext, issue: IssueView, assignee?: string): TaskRow {
  const { work } = ctx.state;
  const labels = issue.labels.map((label) => normalizeLabel(label.name)).filter(Boolean);
  const row = newRow(work, {
    title: issue.title,
    description: issue.body,
    labels: [...new Set(labels)],
    source: issue.source,
    repoId: issue.repoId,
    // The demo also lists issues of other trackers beside a repository; those have no page here.
    ...(issue.url
      ? { external: { key: `#${issue.number}`, url: issue.url, sync: 'synced' as const } }
      : {}),
    ...(assignee ? { assigneeAgentId: assignee as `agt_${string}` } : {}),
  });
  row.issue = issueRef(issue.repoId, issue.number);
  work.place(row, undefined);
  work.log(row, { actor: SYSTEM, code: `::created:${issue.source}` });
  for (const { author, body } of issue.comments.slice(-COMMENTS)) {
    const actor = { kind: 'external' as const, name: author.slice(0, 80) || '?' };
    work.log(row, { actor, code: '::comment', text: body });
  }
  if (issue.state === 'closed') {
    const move = {
      state: work.firstOf('done'),
      code: '::external:closed',
      via: 'external' as const,
    };
    applyChange(work, row, { move }, SYSTEM);
  } else work.changed(row);
  return row;
}
