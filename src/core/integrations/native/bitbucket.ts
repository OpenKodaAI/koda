import * as z from 'zod';
import { KodaError } from '../../kernel';
import { label, parse, identity } from './identity';
import { positive, operation, slug, message, created } from './operation';
import { post, type Client } from './request';
import { denied } from './auth';
import { pages } from './pages';
import { extra, page, words } from './validation';
const repo = { workspace: slug, repo: slug };
const item = { ...repo, issueId: positive };
const sha = z.string().regex(/^[0-9a-f]{40}$/);
const links = extra(z.object({ html: z.object({ href: page }) }));
const pipeline = z.object({ uuid: label, target: z.object({ commit: z.object({ hash: sha }) }) });
function base(a: { workspace: string; repo: string }) {
  return '/2.0/repositories/' + a.workspace + '/' + a.repo;
}
export function pulls(a: { workspace: string; repo: string }) {
  return base(a) + '/pullrequests';
}
function pull(a: { workspace: string; repo: string; issueId: number }) {
  return pulls(a) + '/' + a.issueId;
}
export async function all<T>(c: Client, path: string, schema: z.ZodType<T>) {
  const listed = z.object({ values: z.array(schema), next: z.url().optional() });
  return (
    await pages(undefined, async (url) => {
      const data = parse(listed, (await c.json(url ?? path)).data);
      if (data.next) {
        const next = new URL(data.next);
        if (
          next.origin !== c.origin ||
          next.pathname !== path ||
          next.hash ||
          next.username ||
          next.password ||
          next.searchParams.has('access_token')
        )
          return denied();
      }
      return { items: data.values, next: data.next };
    })
  ).items;
}
const project = z.object({
  uuid: label,
  full_name: label,
  description: extra(words),
  updated_on: extra(label),
  links,
});
/** What a pull request says beside what Koda needs of it. */
export const pullFacts = {
  links,
  author: extra(z.object({ display_name: label })),
  updated_on: extra(label),
};
const pr = z.object({
  id: positive,
  author: z.object({ uuid: label }),
  source: z.object({ commit: z.object({ hash: sha }) }),
  destination: z.object({ commit: z.object({ hash: sha }) }).optional(),
});
export const bucket = {
  list_repositories: operation(z.strictObject({ workspace: slug }), z.array(project), (c, a) =>
    all(c, '/2.0/repositories/' + a.workspace, project),
  ),
  list_pipelines: operation(z.strictObject(repo), z.array(pipeline), (c, a) =>
    all(c, base(a) + '/pipelines/', pipeline),
  ),
  get_diff: operation(z.strictObject(item), z.object({ diff: z.string() }), async (c, a) => {
    const info = parse(pr, (await c.json(pull(a))).data);
    if (info.id !== a.issueId || !info.destination) return denied();
    const spec = info.source.commit.hash + '..' + info.destination.commit.hash;
    return { diff: (await c.send(base(a) + '/diff/' + spec + '?topic=true')).bytes.toString() };
  }),
  update_pull_request: operation(
    z.strictObject({ ...item, title: label }),
    z.object({ id: positive, title: label }),
    async (c, a) => (await c.json(pull(a), post({ title: a.title }, 'PUT'))).data,
  ),
  comment: operation(
    z.strictObject({ ...item, body: message }),
    created,
    async (c, a) => (await c.json(pull(a) + '/comments', post({ content: { raw: a.body } }))).data,
    (d) => d.id,
  ),
  review_pull_request: operation(
    z.strictObject({ ...item, action: z.literal('approve'), sha, acceptRace: z.literal(true) }),
    z.object({ approved: z.literal(true) }),
    async (c, a) => {
      const actor = c.clean(await identity(c));
      const current = parse(pr, (await c.json(pull(a))).data);
      if (current.author.uuid === actor.externalId) throw new KodaError('forge.cannot_review_own');
      if (current.id !== a.issueId || current.source.commit.hash !== a.sha)
        throw new KodaError('forge.head_changed');
      return (await c.json(pull(a) + '/approve', { method: 'POST' })).data;
    },
  ),
  rerun_pipeline: operation(
    z.strictObject({ ...repo, sha }),
    pipeline,
    async (c, a) => {
      const target = { type: 'pipeline_commit_target', commit: { type: 'commit', hash: a.sha } };
      const data = parse(pipeline, (await c.json(base(a) + '/pipelines/', post({ target }))).data);
      if (data.target.commit.hash !== a.sha) throw new KodaError('forge.head_changed');
      return data;
    },
    (d) => d.uuid,
  ),
};
