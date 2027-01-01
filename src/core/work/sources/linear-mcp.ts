import * as z from 'zod';
import { filterOf, passes } from './linear-filter';
import { linearPriority } from './mapping';
import { mcpReader, orNone, type McpRead } from './mcp-answer';
import { HttpsUrl, keyIn, Time } from './parse';
import type { FoundIssue, SourceDirectory, UpstreamIssue } from './ports';

/**
 * Linear over its MCP server (L17 §5.10.8): `get_issue`, `list_issues` and `list_comments`. Linear
 * documents the tools and not their answers, so a shape that differs is refused as a whole.
 */

const Id = z.string().min(1).max(256);
const IssueSchema = z
  .object({
    /** The key in most versions, else the id with the key beside it. */
    id: Id,
    identifier: z.string().min(1).max(64).optional(),
    url: HttpsUrl,
    title: z.string(),
    description: z.string().nullish(),
    priority: z.union([z.number(), z.object({ value: z.number() })]).nullish(),
    dueDate: z.iso.date().nullish(),
    createdAt: Time,
    updatedAt: Time,
    archivedAt: z.string().nullish(),
    status: z.string().min(1),
    statusType: z.string(),
    labels: z.array(z.union([z.string(), z.object({ name: z.string() })])).default([]),
    assignee: z.string().nullish(),
    assigneeId: Id.nullish(),
    team: z.string().optional(),
    teamId: Id,
  })
  .refine((issue) => keyIn(issue.identifier ?? issue.id) !== undefined);
type Issue = z.infer<typeof IssueSchema>;
const ListSchema = z.union([
  z.object({ issues: z.array(IssueSchema) }).transform(({ issues }) => issues),
  z.array(IssueSchema),
]);
const CommentSchema = z.object({
  id: Id,
  body: z.string(),
  createdAt: Time,
  author: z.object({ name: z.string() }).nullish(),
  user: z.object({ name: z.string() }).nullish(),
});
const TalkSchema = z.union([
  z.object({ comments: z.array(CommentSchema) }).transform(({ comments }) => comments),
  z.array(CommentSchema),
]);

const Team = z
  .object({ id: Id, name: z.string(), key: z.string().optional() })
  .transform(({ id, name, key }) => ({ id, name, key: key ?? null }));
const TeamsSchema = z.union([
  z.object({ teams: z.array(Team) }).transform(({ teams }) => teams),
  z.array(Team),
]);

const keyOf = ({ id, identifier }: Issue) => keyIn(identifier ?? id) ?? id;
/**
 * No answer names the organization, which every other `ref` starts with. The key stands for the
 * issue, below the workspace's name out of the address, until the API names both.
 */
const refOf = (issue: Issue) =>
  `linear:${new URL(issue.url).pathname.split('/')[1] ?? ''}:${keyOf(issue)}`;

const found = (issue: Issue): FoundIssue => ({
  id: keyOf(issue),
  ref: refOf(issue),
  key: keyOf(issue),
  title: issue.title,
  url: issue.url,
  state: issue.status,
});

const issueOf = (issue: Issue, comments: UpstreamIssue['comments']): UpstreamIssue => ({
  id: keyOf(issue),
  ref: refOf(issue),
  key: keyOf(issue),
  url: issue.url,
  scopeId: issue.teamId,
  title: issue.title,
  description: issue.description ?? '',
  // The tools name no id of a state. The name is one within its team.
  state: { id: issue.status, name: issue.status, type: issue.statusType },
  priority: linearPriority(
    typeof issue.priority === 'object' ? issue.priority?.value : issue.priority,
  ),
  labels: issue.labels.map((label) => (typeof label === 'string' ? label : label.name)),
  due: issue.dueDate ?? null,
  assignee:
    issue.assigneeId == null
      ? null
      : { id: issue.assigneeId, name: issue.assignee ?? issue.assigneeId },
  createdAt: issue.createdAt,
  updatedAt: issue.updatedAt,
  times: {},
  gone: typeof issue.archivedAt === 'string',
  comments,
});

export function linearMcp(read: McpRead): SourceDirectory {
  const ask = mcpReader(read);
  const list = (accountId: string, args: Record<string, unknown>, signal: AbortSignal) =>
    ask(ListSchema, accountId, 'list_issues', args, signal);
  return {
    // No tool of the server names the user or the workspace, and a link without pushes needs neither.
    self: () => Promise.resolve({ id: '', name: '', siteId: '' }),
    scopes: (accountId, limit, signal) =>
      orNone(ask(TeamsSchema, accountId, 'list_teams', { limit: Math.min(limit, 250) }, signal)),
    async scope(accountId, id, signal) {
      const issues = await list(accountId, { team: id, limit: 50 }, signal);
      const own = issues.filter((issue) => issue.teamId === id || issue.team === id);
      const [first] = own;
      // The tools list no team. One without issues keeps the name it was asked by.
      const states = new Map(own.map(({ status, statusType }) => [status, statusType]));
      const users = new Map(
        own.flatMap(({ assigneeId, assignee }) =>
          assigneeId == null ? [] : [[assigneeId, assignee ?? assigneeId] as const],
        ),
      );
      return {
        id: first?.teamId ?? id,
        name: first?.team ?? id,
        states: [...states].map(([name, type]) => ({ id: name, name, type })),
        users: [...users].map(([userId, name]) => ({ id: userId, name })),
      };
    },
    async read(accountId, idOrKey, signal) {
      const issue = await ask(IssueSchema, accountId, 'get_issue', { id: idOrKey }, signal);
      const talk = await ask(TalkSchema, accountId, 'list_comments', { issueId: issue.id }, signal);
      return issueOf(
        issue,
        talk
          .map(({ id, body, createdAt, author, user }) => ({
            id,
            text: body,
            at: createdAt,
            author: author?.name ?? user?.name ?? 'Linear',
          }))
          .sort((a, b) => a.at - b.at)
          .slice(-50),
      );
    },
    async find(accountId, { text, scopeId, limit }, signal) {
      const query = text.trim();
      const issues = await list(
        accountId,
        {
          limit,
          ...(query === '' ? { orderBy: 'createdAt' } : { query }),
          ...(scopeId === undefined ? {} : { team: scopeId }),
        },
        signal,
      );
      return issues.slice(0, limit).map(found);
    },
    checkFilter: (_accountId, _scopeId, filter) =>
      Promise.resolve().then(() => void filterOf(filter)),
    // Whose the account is stays unknown here, so a filter for its own issues matches none.
    matches: (_accountId, issue, filter) =>
      Promise.resolve().then(() => passes(issue, filterOf(filter), null)),
  };
}
