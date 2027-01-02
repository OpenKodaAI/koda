import { KodaError } from '../../kernel';
import * as z from 'zod';
import { identifier, label, identity, parse } from './identity';
import { github } from './forge';
import { operation, slug, positive, message, content, path, created } from './operation';
import { extra, page, words } from './validation';
const repo = { owner: slug, repo: slug };
const issue = { ...repo, issue_number: positive };
const pull = { ...repo, pull_number: positive };
const login = extra(z.object({ login: label }));
const item = z.object({
  number: positive,
  title: z.string().max(1024),
  state: label,
  html_url: extra(page),
  user: login,
  assignees: extra(z.array(z.object({ login: label }))),
  labels: extra(z.array(z.object({ name: label }))),
  updated_at: extra(label),
});
const pullId = (data: z.infer<typeof item>) => String(data.number);
const repository = '/repos/{owner}/{repo}';
const pulls = repository + '/pulls';
const pr = pulls + '/{pull_number}';
const issues = repository + '/issues/{issue_number}';
const sha = z.string().regex(/^[a-f0-9]{40}$/);
function route(method: string, url: string) {
  return async (c: Parameters<typeof github>[0], args: Record<string, unknown>) =>
    (await (await github(c))(method + ' ' + url, args)).data;
}
export const githubTools = {
  list_repositories: operation(
    z.strictObject({}),
    z.array(
      z.object({
        id: identifier,
        full_name: label,
        private: z.boolean(),
        description: extra(words),
        html_url: extra(page),
        stargazers_count: extra(z.int()),
        updated_at: extra(label),
      }),
    ),
    route('GET', '/user/repos'),
  ),
  list_pull_requests: operation(z.strictObject(repo), z.array(item), route('GET', pulls)),
  list_issues: operation(z.strictObject(repo), z.array(item), route('GET', repository + '/issues')),
  get_diff: operation(
    z.strictObject(pull),
    z.array(
      z.object({
        filename: z.string().max(1024),
        status: label,
        patch: z.string().max(200_000).optional(),
      }),
    ),
    route('GET', pr + '/files'),
  ),
  get_file: operation(
    z.strictObject({ ...repo, path, ref: label }),
    content,
    route('GET', repository + '/contents/{path}'),
  ),
  list_workflows: operation(
    z.strictObject(repo),
    z.object({
      workflows: z.array(
        z.object({ id: identifier, name: label, state: label, html_url: extra(page) }),
      ),
    }),
    route('GET', repository + '/actions/workflows'),
  ),
  create_pull_request: operation(
    z.strictObject({ ...repo, title: label, head: label, base: label, body: message.optional() }),
    item,
    route('POST', pulls),
    pullId,
  ),
  update_pull_request: operation(
    z.strictObject({ ...pull, title: label, body: message.optional() }),
    item,
    route('PATCH', pr),
  ),
  review_pull_request: operation(
    z.strictObject({
      ...pull,
      event: z.enum(['APPROVE', 'REQUEST_CHANGES', 'COMMENT']),
      body: message,
      commit_id: sha,
    }),
    created,
    async (c, a) => {
      const { owner, repo, pull_number, event, commit_id } = a;
      const actor = await identity(c);
      const current = parse(
        z.object({
          number: z.literal(pull_number),
          user: z.object({ id: identifier }),
          head: z.object({ sha }),
        }),
        await route('GET', pr)(c, { owner, repo, pull_number }),
      );
      if (current.user.id === actor.externalId && event !== 'COMMENT')
        throw new KodaError('forge.cannot_review_own');
      if (current.head.sha !== commit_id) throw new KodaError('forge.head_changed');
      const state = {
        APPROVE: 'APPROVED',
        REQUEST_CHANGES: 'CHANGES_REQUESTED',
        COMMENT: 'COMMENTED',
      };
      return parse(
        created.extend({ state: z.literal(state[event]), commit_id: z.literal(commit_id) }),
        await route('POST', pr + '/reviews')(c, a),
      );
    },
    (d) => d.id,
  ),
  comment_issue: operation(
    z.strictObject({ ...issue, body: message }),
    created,
    route('POST', issues + '/comments'),
    (d) => d.id,
  ),
  add_label: operation(
    z.strictObject({ ...issue, labels: z.array(label).min(1).max(20) }),
    z.array(z.object({ name: label })),
    route('POST', issues + '/labels'),
  ),
  merge_pull_request: operation(
    z.strictObject({ ...pull, sha }),
    z.object({ merged: z.literal(true), sha: label }),
    route('PUT', pr + '/merge'),
  ),
  rerun_workflow: operation(
    z.strictObject({ ...repo, run_id: positive }),
    z.object({}),
    route('POST', repository + '/actions/runs/{run_id}/rerun'),
  ),
};
