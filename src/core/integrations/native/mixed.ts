import { pages } from './pages';
import { extra, page as address, parse, words } from './validation';
import { all, pulls, pullFacts, bucket } from './bitbucket';
import { projects } from './vercel';
import * as z from 'zod';
import { identifier, label, identity, intercomHeaders } from './identity';
import { created, message, operation, positive, slug } from './operation';
import { post } from './request';

const reply = z.strictObject({ conversation_id: slug, body: message });
function respond(message_type: 'comment' | 'note') {
  return operation(reply, created, async (c, a) => {
    const admin = c.clean(await identity(c));
    const payload = { message_type, type: 'admin', admin_id: admin.externalId, body: a.body };
    return (
      await c.json('/conversations/' + a.conversation_id + '/reply', {
        ...post(payload),
        headers: { 'Content-Type': 'application/json', ...intercomHeaders },
      })
    ).data;
  });
}
const conversation = z.object({
  id: identifier,
  state: label,
  title: extra(label),
  read: extra(z.boolean()),
  updated_at: extra(z.int()),
  source: extra(
    z.object({
      subject: extra(words),
      body: extra(words),
      author: extra(z.object({ name: extra(label), email: extra(label) })),
    }),
  ),
});
export const intercomTools = {
  search_contacts: operation(
    z.strictObject({ email: z.email() }),
    z.object({
      data: z.array(
        z.object({
          id: identifier,
          name: label.nullish(),
          email: label.nullish(),
          phone: extra(label),
        }),
      ),
    }),
    async (c, a) =>
      (
        await c.json('/contacts/search', {
          ...post({ query: { field: 'email', operator: '=', value: a.email } }),
          headers: { ...intercomHeaders, 'Content-Type': 'application/json' },
        })
      ).data,
  ),
  search_articles: operation(
    z.strictObject({ phrase: label, page: positive.default(1) }),
    z.object({
      data: z.union([
        z.array(z.never()).max(0),
        z.object({
          articles: z.array(
            z.object({
              id: identifier,
              title: label,
              description: extra(words),
              url: extra(address),
              state: extra(label),
              updated_at: extra(z.int()),
            }),
          ),
        }),
      ]),
    }),
    async (c, a) =>
      (
        await c.json(
          '/articles/search?' + new URLSearchParams({ phrase: a.phrase, page: String(a.page) }),
          { headers: intercomHeaders },
        )
      ).data,
  ),

  search_conversations: operation(
    z.strictObject({ updatedAfter: z.int().nonnegative() }),
    z.array(conversation),
    async (c, a) =>
      (
        await pages(undefined, async (cursor) => {
          const payload = {
            query: { field: 'updated_at', operator: '>', value: a.updatedAfter },
            ...(cursor ? { pagination: { starting_after: cursor } } : {}),
          };
          const reply = await c.json('/conversations/search', {
            ...post(payload),
            headers: { 'Content-Type': 'application/json', ...intercomHeaders },
          });
          const page = parse(
            z.object({
              conversations: z.array(conversation),
              pages: z
                .object({
                  next: z.object({ starting_after: z.string().min(1).max(4096) }).nullish(),
                })
                .optional(),
            }),
            reply.data,
          );
          return { items: page.conversations, next: page.pages?.next?.starting_after };
        })
      ).items,
  ),
  reply: respond('comment'),
  add_note: respond('note'),
};
const deployment = z.object({
  uid: label,
  name: label,
  state: label.optional(),
  projectId: extra(label),
  target: extra(label),
  created: extra(z.int()),
  inspectorUrl: extra(address),
  meta: extra(
    z.object({
      githubCommitRef: extra(label),
      githubCommitSha: extra(label),
      githubCommitMessage: extra(words),
    }),
  ),
});
export const vercelTools = {
  ...projects,
  list_deployments: operation(
    z.strictObject({ teamId: slug }),
    z.array(deployment),
    async (c, a) =>
      (
        await pages(undefined, async (cursor) => {
          const result = await c.json(
            '/v7/deployments?teamId=' + a.teamId + (cursor ? '&until=' + cursor : ''),
          );
          const page = parse(
            z.object({
              deployments: z.array(deployment),
              pagination: z.object({ next: z.int().nonnegative().nullable() }).optional(),
            }),
            result.data,
          );
          return { items: page.deployments, next: page.pagination?.next?.toString() };
        })
      ).items,
  ),
  redeploy: operation(
    z.strictObject({ teamId: slug, deploymentId: slug, name: slug }),
    created,
    async (c, a) =>
      (
        await c.json(
          '/v13/deployments?teamId=' + a.teamId,
          post({ deploymentId: a.deploymentId, name: a.name }),
        )
      ).data,
    (d) => d.id,
  ),
};
const repo = { workspace: slug, repo: slug };
const pr = z.object({ id: positive, title: label, state: label, ...pullFacts });
export const bitbucketTools = {
  ...bucket,
  list_pull_requests: operation(z.strictObject(repo), z.array(pr), (c, a) => all(c, pulls(a), pr)),
  create_pull_request: operation(
    z.strictObject({ ...repo, title: label, source: label, destination: label }),
    pr,
    async (c, a) => {
      const body = {
        title: a.title,
        source: { branch: { name: a.source } },
        destination: { branch: { name: a.destination } },
      };
      return (await c.json(pulls(a), post(body))).data;
    },
    (d) => String(d.id),
  ),
};
