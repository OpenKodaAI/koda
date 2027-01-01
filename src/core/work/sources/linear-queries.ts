import * as z from 'zod';
import { linearPriority } from './mapping';
import { HttpsUrl, newest, Time } from './parse';
import type { IssueField, UpstreamIssue } from './ports';

/** Linear's issue as the sync reads it, and the queries for it. */

const COMMENTS = 50;
const Id = z.string().min(1).max(256);
const Ref = z.object({ id: Id }).nullable().optional();
const Named = z.object({ id: Id, name: z.string() });

const Change = z.object({
  createdAt: Time,
  fromState: Ref,
  toState: Ref,
  fromAssignee: Ref,
  toAssignee: Ref,
  fromPriority: z.number().nullish(),
  toPriority: z.number().nullish(),
  fromDueDate: z.string().nullish(),
  toDueDate: z.string().nullish(),
  fromTitle: z.string().nullish(),
  toTitle: z.string().nullish(),
  updatedDescription: z.boolean().nullish(),
  addedLabelIds: z.array(z.string()).nullish(),
  removedLabelIds: z.array(z.string()).nullish(),
});

export const LinearIssueSchema = z.object({
  id: Id,
  identifier: z.string().min(1).max(64),
  url: HttpsUrl,
  title: z.string(),
  description: z.string().nullish(),
  priority: z.number().nullish(),
  dueDate: z.iso.date().nullish(),
  createdAt: Time,
  updatedAt: Time,
  archivedAt: z.string().nullish(),
  trashed: z.boolean().nullish(),
  state: Named.extend({ type: z.string() }),
  assignee: Named.nullish(),
  team: z.object({ id: Id, organization: z.object({ id: Id }) }),
  labels: z.object({ nodes: z.array(z.object({ name: z.string() })) }),
  history: z.object({ nodes: z.array(Change) }),
  comments: z.object({
    nodes: z.array(
      z.object({
        id: Id,
        body: z.string(),
        createdAt: Time,
        user: Named.nullish(),
        botActor: z.object({ name: z.string().nullish() }).nullish(),
      }),
    ),
  }),
});
export type LinearIssue = z.infer<typeof LinearIssueSchema>;

const ISSUE = `id identifier url title description priority dueDate createdAt updatedAt archivedAt
  trashed state { id name type } assignee { id name } team { id organization { id } }
  labels(first: 100) { nodes { name } }
  history(first: 50) { nodes { createdAt fromState { id } toState { id } fromAssignee { id }
    toAssignee { id } fromPriority toPriority fromDueDate toDueDate fromTitle toTitle
    updatedDescription addedLabelIds removedLabelIds } }
  comments(first: ${COMMENTS.toString()}, orderBy: createdAt) { nodes { id body createdAt
    user { id name } botActor { name } } }`;
const FOUND = 'id identifier url title state { name } team { organization { id } }';

export const FoundSchema = z.object({
  id: Id,
  identifier: z.string().min(1).max(64),
  url: HttpsUrl,
  title: z.string(),
  state: z.object({ name: z.string() }),
  team: z.object({ organization: z.object({ id: Id }) }),
});

export const LINEAR_QUERIES = {
  self: 'query KodaSelf { viewer { id name } organization { id } }',
  issue: `query KodaTask($id: String!) { issue(id: $id) { ${ISSUE} } }`,
  teams: `query KodaTeams($first: Int, $after: String) {
    teams(first: $first, after: $after) {
      nodes { id key name } pageInfo { hasNextPage endCursor } } }`,
  team: `query KodaTeam($id: String!) { team(id: $id) { id name
    states(first: 250) { nodes { id name type position } }
    members(first: 250) { nodes { id name } } } }`,
  search: `query KodaSearch($term: String!, $team: String, $first: Int) {
    found: searchIssues(term: $term, teamId: $team, first: $first) { nodes { ${FOUND} } } }`,
  latest: `query KodaLatest($filter: IssueFilter, $first: Int) {
    found: issues(filter: $filter, first: $first, orderBy: updatedAt) { nodes { ${FOUND} } } }`,
  labels: `query KodaLabels($filter: IssueLabelFilter, $after: String) {
    issueLabels(filter: $filter, first: 250, after: $after) {
      nodes { id name } pageInfo { hasNextPage endCursor } } }`,
  update: `mutation KodaUpdate($id: String!, $input: IssueUpdateInput!) {
    done: issueUpdate(id: $id, input: $input) { success } }`,
  comment: `mutation KodaComment($input: CommentCreateInput!) {
    done: commentCreate(input: $input) { success } }`,
  findComment: 'query KodaFindComment($id: String!) { comment(id: $id) { id } }',
} as const;

const fieldsOf = (change: z.infer<typeof Change>): IssueField[] => {
  const moved: [IssueField, unknown, unknown][] = [
    ['state', change.fromState?.id, change.toState?.id],
    ['assignee', change.fromAssignee?.id, change.toAssignee?.id],
    ['priority', change.fromPriority, change.toPriority],
    ['due', change.fromDueDate, change.toDueDate],
    ['title', change.fromTitle, change.toTitle],
    ['description', false, change.updatedDescription ?? false],
    ['labels', 0, (change.addedLabelIds?.length ?? 0) + (change.removedLabelIds?.length ?? 0)],
  ];
  return moved.flatMap(([field, from, to]) => ((from ?? null) === (to ?? null) ? [] : [field]));
};

export function linearIssue(issue: LinearIssue): UpstreamIssue {
  const { history, comments, team } = issue;
  return {
    id: issue.id,
    ref: `linear:${team.organization.id}:${issue.id}`,
    key: issue.identifier,
    url: issue.url,
    scopeId: team.id,
    title: issue.title,
    description: issue.description ?? '',
    state: issue.state,
    priority: linearPriority(issue.priority),
    labels: issue.labels.nodes.map(({ name }) => name),
    due: issue.dueDate ?? null,
    assignee: issue.assignee ?? null,
    createdAt: issue.createdAt,
    updatedAt: issue.updatedAt,
    times: newest(
      history.nodes.flatMap((change) =>
        fieldsOf(change).map((field) => [field, change.createdAt] as const),
      ),
    ),
    gone: issue.trashed === true || typeof issue.archivedAt === 'string',
    comments: comments.nodes
      .map(({ id, body, createdAt, user, botActor }) => ({
        id,
        text: body,
        at: createdAt,
        author: user?.name ?? botActor?.name ?? 'Linear',
        marker: id,
      }))
      .sort((a, b) => a.at - b.at),
  };
}
