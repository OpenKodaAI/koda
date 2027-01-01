import * as z from 'zod';
import type { EventName } from '@koda/contracts/events';
import type { VendorEvent } from '../work/intake';
import { cachedIssue, cachedPipeline, cachedPull } from './cache';
import type { Client } from './client';
import type { ForgeDeps } from './ports';
import { id, row, segment, stamp, text, wrap } from './protocol';

/** What a trigger sees of a pull request, an issue, a pipeline and a release (L18 §5.7.1). */

const HOUR = 3_600_000;

export const NAMES = {
  github: {
    'issue.opened': 'issues.opened',
    'pr.opened': 'pull_request.opened',
    'pr.merged': 'pull_request.merged',
    'pr.review_requested': 'pull_request.review_requested',
    'pipeline.failed': 'workflow_run.failed',
  },
  gitlab: {
    'issue.opened': 'issue.opened',
    'pr.opened': 'merge_request.opened',
    'pr.merged': 'merge_request.merged',
    'pipeline.failed': 'pipeline.failed',
  },
  bitbucket: {
    'pr.opened': 'pullrequest:created',
    'pr.merged': 'pullrequest:fulfilled',
  },
} as const satisfies Record<string, Partial<Record<EventName, string>>>;

export const StoredSchema = z.object({
  number: z.union([z.string(), z.number()]).transform(String),
  dedupKey: z.string(),
  authorLogin: z.string().optional(),
  reviewer: z.string().optional(),
  worktreeId: z.string().optional(),
  agentId: z.string().optional(),
});

type Stored = z.infer<typeof StoredSchema>;
export type Release = { id: string; at: number; event: VendorEvent };

const web = (c: Client, path: string) => `https://${c.t.host}/${c.t.path}${path}`;

export function pullEvent(
  c: Client,
  name: string,
  stored: Stored,
  since: number,
  pullRun: ForgeDeps['pullRun'],
) {
  const pull = cachedPull(c, Number(stored.number));
  if (!pull) return null;
  const opened = name === NAMES[c.t.provider]['pr.opened'];
  const at = Date.parse(opened ? pull.createdAt : pull.updatedAt);
  if (at < since) return null;
  const url = web(
    c,
    (c.gh ? '/pull/' : c.gl ? '/-/merge_requests/' : '/pull-requests/') + stored.number,
  );
  const { worktreeId, agentId, reviewer } = stored;
  const runId = worktreeId && agentId ? pullRun?.(worktreeId, agentId, at) : undefined;
  return {
    title: pull.title,
    url,
    occurredAt: at,
    // Only the author of a new one is known to have done it.
    actor: opened ? { id: pull.author.name } : null,
    item: { kind: 'pull', id: `${c.t.repoId}#${stored.number}`, key: `#${stored.number}`, url },
    fields: {
      author: pull.author.name,
      status: pull.state,
      label: pull.labels,
      branch: pull.sourceBranch,
      base: pull.targetBranch,
      ...(reviewer === undefined ? {} : { reviewer }),
    },
    raw: pull,
    ...(opened && runId !== undefined ? { causedByRunId: runId } : {}),
  };
}

export function issueView(c: Client, number: string) {
  const found = cachedIssue(c, Number(number));
  if (!found) return null;
  const { at, ...view } = found;
  const url = view.url ?? web(c, (c.gl ? '/-' : '') + '/issues/' + number);
  return {
    changedAt: Date.parse(at),
    createdAt: Date.parse(view.createdAt),
    seen: {
      title: view.title,
      url,
      actor: null,
      item: { kind: 'issue', id: `${c.t.repoId}#${number}`, key: `#${number}`, url },
      fields: {
        author: view.author,
        status: view.state,
        label: view.labels.map(({ name }) => name),
      },
      raw: view,
    },
  };
}

export function issueItem(c: Client, resource: string, number: string, closing = false) {
  const view = issueView(c, number);
  if (!view) return null;
  const { changedAt, seen } = view;
  const { status } = seen.fields;
  return {
    ...seen,
    kind: 'item',
    occurredAt: changedAt,
    resource,
    thread: number,
    state: { status },
    version: String(changedAt),
    changeIds: { status: `${status}:${changedAt}` },
    ...(closing && status === 'closed' ? { previous: { status: 'open' } } : {}),
  } satisfies VendorEvent;
}

export function pipelineEvent(c: Client, runId: string, since: number) {
  const run = cachedPipeline(c, runId);
  if (!run) return null;
  const at = Date.parse(run.startedAt);
  // It can have started long before it failed.
  if (at < since - 24 * HOUR) return null;
  const { attempt: _attempt, ...raw } = run;
  const url = run.workflowUrl;
  return {
    title: run.name,
    ...(url === undefined ? {} : { url }),
    occurredAt: null,
    actor: null,
    item: { kind: 'pipeline', id: `${c.t.repoId}#run:${runId}`, ...(url && { url }) },
    fields: { status: run.status, branch: run.branch, workflow: run.name },
    raw,
  };
}

export function release(c: Client, resource: string, raw: unknown): Release | null {
  const data = row(raw);
  if (data.draft === true || typeof data.published_at !== 'string') return null;
  const at = Date.parse(stamp(data.published_at));
  const releaseId = id(data.id);
  const author = typeof data.author === 'object' && data.author ? row(data.author) : null;
  const tag = text(data.tag_name);
  const url = web(c, '/releases/tag/' + segment(tag));
  return {
    id: releaseId,
    at,
    event: {
      kind: 'occurrence',
      event: 'release.published',
      key: [c.t.repoId, 'release.published', releaseId, at].join(':'),
      occurredAt: at,
      actor: author ? { id: text(author.login) } : null,
      resource,
      item: { kind: 'release', id: `${c.t.repoId}#release:${releaseId}`, key: tag, url },
      thread: null,
      title: wrap(data.name) || tag,
      url,
      fields: { tag, prerelease: data.prerelease === true },
      raw: { id: releaseId, tag, name: wrap(data.name), body: wrap(data.body) },
    },
  };
}
