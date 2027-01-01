import * as z from 'zod';
import { KodaError } from '../../kernel';
import { clauseOf, quoted } from './jira-jql';
import { ISSUE_FIELDS, jiraIssue, JiraCommentSchema, JiraIssueSchema } from './jira-issue';
import { mcpReader, orNone, type McpRead } from './mcp-answer';
import { keyIn } from './parse';
import type { FoundIssue, SourceDirectory } from './ports';

/**
 * Jira over Atlassian's MCP server (L17 §5.10.8): `getJiraIssue` and `searchJiraIssuesUsingJql`,
 * whose documented answers are those of the REST API. A shape that differs is refused as a whole.
 * Each call names the site by its `cloudId`, which the server tells.
 */

const FIELDS = [...ISSUE_FIELDS.split(','), 'comment'];
const Self = z.object({ self: z.url({ protocol: /^https$/ }) });
const Issue = JiraIssueSchema.and(Self).and(
  z.object({
    fields: z.object({
      comment: z.object({ comments: z.array(JiraCommentSchema) }).optional(),
      project: z.object({ name: z.string().optional() }),
    }),
  }),
);
const Found = z.object({
  issues: z.union([z.array(Issue), z.object({ nodes: z.array(Issue) }).transform((i) => i.nodes)]),
});
const Projects = z
  .object({ values: z.array(z.object({ id: z.string(), key: z.string(), name: z.string() })) })
  .transform(({ values }) => values);
const Site = z
  .object({ cloudId: z.string().min(1), url: z.string().optional() })
  .or(z.object({ id: z.string().min(1), url: z.string().optional() }));
const Sites = z.union([
  z.array(Site),
  z.object({ resources: z.array(Site) }).transform(({ resources }) => resources),
  z.object({ sites: z.array(Site) }).transform(({ sites }) => sites),
]);
type Issue = z.infer<typeof Issue>;

/** Only an address of the site itself tells which one it is. */
function siteOf({ self }: Issue): string {
  const { host } = new URL(self);
  if (!/^[a-z0-9][a-z0-9-]*\.atlassian\.net$/i.test(host))
    throw new KodaError('tasks.external_unparseable');
  return host.toLowerCase();
}
const issueOf = (issue: Issue) =>
  jiraIssue(siteOf(issue), issue, issue.fields.comment?.comments.slice(-50) ?? []);

export function jiraMcp(read: McpRead): SourceDirectory {
  const plain = mcpReader(read);
  const clouds = new Map<string, string>();
  async function cloudOf(accountId: string, signal: AbortSignal): Promise<string> {
    const known = clouds.get(accountId);
    if (known !== undefined) return known;
    const sites = await plain(Sites, accountId, 'getAccessibleAtlassianResources', {}, signal);
    // One site is there once for each of its apps.
    const ids = new Set(sites.map((site) => ('cloudId' in site ? site.cloudId : site.id)));
    const [only] = ids;
    if (only === undefined) throw new KodaError('integrations.scope_missing');
    // An issue key can be on each of them. The credential for the API names the one that is meant.
    if (ids.size > 1) throw new KodaError('integrations.api_credential_required');
    clouds.set(accountId, only);
    return only;
  }
  async function ask<T>(
    schema: z.ZodType<T>,
    accountId: string,
    tool: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<T> {
    const cloudId = await cloudOf(accountId, signal);
    try {
      return await plain(schema, accountId, tool, { cloudId, ...args }, signal);
    } catch (error) {
      // The account can have been connected again to another site.
      clouds.delete(accountId);
      throw error;
    }
  }
  const search = async (accountId: string, jql: string, limit: number, signal: AbortSignal) =>
    (
      await ask(
        Found,
        accountId,
        'searchJiraIssuesUsingJql',
        { jql, maxResults: limit, fields: FIELDS },
        signal,
      )
    ).issues;
  return {
    // The two tools name neither, and a link without pushes needs neither.
    self: () => Promise.resolve({ id: '', name: '', siteId: '' }),
    scopes: (accountId, limit, signal) =>
      orNone(
        ask(Projects, accountId, 'listJiraProjects', { maxResults: Math.min(limit, 50) }, signal),
      ),
    async scope(accountId, id, signal) {
      const jql = `project = ${quoted(id)} ORDER BY updated DESC`;
      const issues = await search(accountId, jql, 50, signal);
      const project = issues[0]?.fields.project;
      const states = new Map(
        issues.map(({ fields: { status } }) => [
          status.id,
          { id: status.id, name: status.name, type: status.statusCategory.key },
        ]),
      );
      const users = new Map(
        issues.flatMap(({ fields: { assignee } }) =>
          assignee ? [[assignee.accountId, assignee.displayName] as const] : [],
        ),
      );
      return {
        id: project?.id ?? id,
        name: project?.name ?? id,
        states: [...states.values()],
        users: [...users].map(([userId, name]) => ({ id: userId, name })),
      };
    },
    read: async (accountId, issueIdOrKey, signal) =>
      issueOf(
        await ask(
          Issue,
          accountId,
          'getJiraIssue',
          { issueIdOrKey, fields: FIELDS, expand: 'changelog' },
          signal,
        ),
      ),
    async find(accountId, { text, scopeId, limit }, signal) {
      const key = keyIn(text);
      const words = text.trim();
      const clauses = [
        ...(scopeId === undefined ? [] : [`project = ${quoted(scopeId)}`]),
        ...(key !== undefined
          ? [`key = ${quoted(key)}`]
          : words === ''
            ? []
            : [`text ~ ${quoted(words)}`]),
      ];
      const where = clauses.length > 0 ? clauses.join(' AND ') : 'updated >= -365d';
      const order = words === '' ? 'created' : 'updated';
      const issues = await search(accountId, `${where} ORDER BY ${order} DESC`, limit, signal);
      return issues.slice(0, limit).map((issue): FoundIssue => {
        const { id, ref, title, url, state } = issueOf(issue);
        return { id, ref, key: issue.key, title, url, state: state.name };
      });
    },
    async checkFilter(accountId, scopeId, filter, signal) {
      const clause = clauseOf(filter);
      if (clause !== '')
        await search(accountId, `project = ${quoted(scopeId)} AND (${clause})`, 1, signal);
    },
    async matches(accountId, issue, filter, signal) {
      const clause = clauseOf(filter);
      if (clause === '') return true;
      const jql = `id = ${quoted(issue.id)} AND (${clause})`;
      return (await search(accountId, jql, 1, signal)).some(({ id }) => id === issue.id);
    },
  };
}
