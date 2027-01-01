import { IssueSchema, PipelineSchema, PullRequestSchema } from '@koda/contracts/entities/forge';
import type { Client } from './client';
import { json, scope, parse } from './protocol';
import { suggested } from './target';
import { slice } from './pages';
import { complete } from './windows';
import { pullSummary } from './pull-summary';
import * as z from 'zod';

function records(c: Client, kind: string) {
  c.check();
  return c.d.db.conn
    .prepare(
      'select payload_json from forge_objects where repo_id=? and kind=? and key like ? order by sort_at desc,key',
    )
    .pluck()
    .all(c.t.repoId, kind, scope(c.t) + ':%')
    .map((value) => json(parse(z.string(), value)));
}
export function pullList(c: Client, state: string, cursor?: string) {
  if (state !== 'all' && !complete(c, 'pull', state === 'open' || state === 'draft')) return null;
  const items = records(c, 'pull')
    .map((v) => parse(PullRequestSchema, v))
    .filter((x) => state === 'all' || x.state === state)
    .map((p) => ({
      ...pullSummary(p),
      fixAgentId: parse(
        PullRequestSchema.shape.fixAgentId,
        suggested(c, p.number, p.sourceBranch).agentId,
      ),
    }));
  return items.length || state === 'all' ? slice(c, 'pulls:' + state, items, cursor, 30) : null;
}
export function issueList(c: Client, state?: string, cursor?: string) {
  if (!complete(c, 'issue', state === 'open')) return null;
  const items = records(c, 'issue')
    .map((v) => parse(IssueSchema.strip(), v))
    .filter((x) => !state || x.state === state)
    .map(({ comments: _comments, ...issue }) => issue);
  return items.length ? slice(c, 'issues:' + state, items, cursor, 100) : null;
}
export function pipelineList(c: Client, branch?: string, cursor?: string) {
  if (!complete(c, 'pipeline', false)) return null;
  const items = records(c, 'pipeline')
    .map((v) => parse(PipelineSchema.strip(), v))
    .filter((x) => !branch || x.branch === branch);
  return items.length ? slice(c, 'pipelines:' + branch, items, cursor, 100) : null;
}
