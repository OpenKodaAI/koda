import * as z from 'zod';
import { KodaError } from '../../kernel';
import { malformed, limited, send, vendorNow, withApi } from './http';
import type { AccountEventDeps } from './ports';

/** The parts of Linear's GraphQL API that events need (docs/research/integrations/linear.md). */

export const LINEAR = 'https://api.linear.app';
const PAGE = 50;
/** More than this since the last poll is too much to tell one by one. */
const PAGES = 40;

const Person = z.object({ id: z.string(), name: z.string().optional() }).nullable().optional();
const Named = z.object({ name: z.string() }).nullable().optional();
const Page = z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() });
const Change = z.object({
  id: z.string(),
  createdAt: z.iso.datetime(),
  actor: Person,
  fromState: Named,
  toState: Named,
  fromAssignee: Person,
  toAssignee: Person,
});
export const IssueSchema = z.object({
  id: z.string(),
  identifier: z.string(),
  url: z.string(),
  title: z.string(),
  priority: z.number().nullable().optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  archivedAt: z.string().nullable().optional(),
  state: Named,
  assignee: Person,
  creator: Person,
  team: z.object({ id: z.string(), key: z.string().optional() }),
  labels: z.object({ nodes: z.array(z.object({ name: z.string() })) }).optional(),
  history: z.object({ nodes: z.array(Change) }),
});
export const CommentSchema = z.object({
  id: z.string(),
  body: z.string(),
  url: z.string().optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime().optional(),
  user: Person,
  issue: z.object({
    id: z.string(),
    title: z.string(),
    team: z.object({ id: z.string() }).optional(),
  }),
});
export type LinearIssue = z.infer<typeof IssueSchema>;
export type LinearComment = z.infer<typeof CommentSchema>;

const ISSUE = `id identifier url title priority createdAt updatedAt archivedAt state { name }
  assignee { id name } creator { id name } team { id key } labels { nodes { name } }
  history(first: 20) { nodes { id createdAt actor { id name } fromState { name } toState { name }
    fromAssignee { id name } toAssignee { id name } } }`;
const COMMENT = `id body url createdAt updatedAt user { id name } issue { id title team { id } }`;

const QUERIES = {
  viewer: 'query KodaViewer { viewer { id name } }',
  issue: `query KodaIssue($id: String!) { issue(id: $id) { ${ISSUE} } }`,
  issues: `query KodaIssues($filter: IssueFilter, $after: String) {
    page: issues(filter: $filter, after: $after, first: ${PAGE}, orderBy: updatedAt,
      includeArchived: true) {
      nodes { ${ISSUE} } pageInfo { hasNextPage endCursor } } }`,
  /** Both lists at once, with what was archived or deleted since: what everybody asks of a team costs one request. */
  changes: `query KodaChanges($issues: IssueFilter, $comments: CommentFilter) {
    issues(filter: $issues, first: ${PAGE}, orderBy: updatedAt, includeArchived: true) {
      nodes { ${ISSUE} } pageInfo { hasNextPage endCursor } }
    comments(filter: $comments, first: ${PAGE}, orderBy: updatedAt) {
      nodes { ${COMMENT} } pageInfo { hasNextPage endCursor } } }`,
  comments: `query KodaComments($filter: CommentFilter, $after: String) {
    page: comments(filter: $filter, after: $after, first: ${PAGE}, orderBy: updatedAt) {
      nodes { ${COMMENT} } pageInfo { hasNextPage endCursor } } }`,
} as const;

const Failure = z.object({
  errors: z
    .array(
      z.object({
        message: z.string().optional(),
        extensions: z.object({ code: z.string().optional() }).optional(),
      }),
    )
    .min(1),
});
/** Why Linear refused a request. Its words stay here: they can repeat what was sent. */
export type LinearRefusal = 'missing' | 'forbidden' | 'invalid' | 'other';

function refusalOf({ errors }: z.infer<typeof Failure>): LinearRefusal {
  const codes = errors.map(({ extensions }) => extensions?.code);
  if (errors.every(({ message }) => /^Entity not found/i.test(message ?? ''))) return 'missing';
  if (codes.includes('FORBIDDEN')) return 'forbidden';
  return codes.includes('INPUT_ERROR') || codes.includes('GRAPHQL_VALIDATION_FAILED')
    ? 'invalid'
    : 'other';
}

/** One GraphQL request. The answer is the `data` of Linear, or why there is none. */
export async function linearRequest(
  deps: Pick<AccountEventDeps, 'transport' | 'clock'>,
  secret: string,
  body: { query: string; variables: object },
  signal: AbortSignal,
): Promise<{ data: unknown; refused?: LinearRefusal; now: number }> {
  const { data, headers } = await withApi(() =>
    send(
      deps,
      {
        origin: LINEAR,
        path: '/graphql',
        method: 'POST',
        // A personal key goes without a scheme. Everything else is an OAuth token.
        headers: { authorization: secret.startsWith('lin_api_') ? secret : `Bearer ${secret}` },
        json: body,
        secret,
        signal,
      },
      // Linear answers its rate limit and a refused input with status 400 and a code.
      [400],
    ),
  );
  const now = vendorNow(headers, deps.clock.now());
  const failed = Failure.safeParse(data);
  if (!failed.success) {
    const parsed = z.object({ data: z.unknown() }).safeParse(data);
    if (!parsed.success) throw malformed();
    return { data: parsed.data.data, now };
  }
  const codes = failed.data.errors.map(({ extensions }) => extensions?.code);
  if (codes.includes('RATELIMITED')) {
    const wait = Number(headers.get('x-ratelimit-requests-reset')) - deps.clock.now();
    throw limited(Number.isFinite(wait) && wait > 0 ? wait : 60_000);
  }
  if (codes.includes('AUTHENTICATION_ERROR'))
    throw new KodaError('integrations.api_credential_invalid');
  return { data: null, refused: refusalOf(failed.data), now };
}

export function linearApi(
  deps: Pick<AccountEventDeps, 'transport' | 'clock' | 'credentials'>,
  accountId: string,
  signal: AbortSignal,
) {
  return linearClient(deps, () => deps.credentials.api('linear', accountId, LINEAR), signal);
}

export function linearClient(
  deps: Pick<AccountEventDeps, 'transport' | 'clock'>,
  token: () => string,
  signal: AbortSignal,
) {
  async function ask<T>(query: string, variables: object, schema: z.ZodType<T>) {
    const { data, refused, now } = await linearRequest(deps, token(), { query, variables }, signal);
    if (refused) throw malformed();
    const parsed = schema.safeParse(data);
    if (!parsed.success) throw malformed();
    return { data: parsed.data, now };
  }

  const listOf = <T>(node: z.ZodType<T>) => z.object({ nodes: z.array(node), pageInfo: Page });

  /** The rest of a list. `complete` is false when it is too long to read. */
  async function rest<T>(
    query: string,
    filter: object,
    node: z.ZodType<T>,
    first: { nodes: T[]; pageInfo: z.infer<typeof Page> },
  ) {
    const nodes = [...first.nodes];
    let { hasNextPage, endCursor } = first.pageInfo;
    for (let page = 1; page < PAGES && hasNextPage && endCursor !== null; page += 1) {
      const { data } = await ask(
        query,
        { filter, after: endCursor },
        z.object({ page: listOf(node) }),
      );
      nodes.push(...data.page.nodes);
      ({ hasNextPage, endCursor } = data.page.pageInfo);
    }
    return { nodes, complete: !hasNextPage };
  }

  return {
    viewer: async () =>
      (await ask(QUERIES.viewer, {}, z.object({ viewer: z.object({ id: z.string() }) }))).data
        .viewer.id,
    issue: async (id: string) =>
      (await ask(QUERIES.issue, { id }, z.object({ issue: IssueSchema.nullable() }))).data.issue,
    /** `all` false reads only the newest of each. */
    async changes(issues: object, comments: object, all: boolean) {
      const { data, now } = await ask(
        QUERIES.changes,
        { issues, comments },
        z.object({ issues: listOf(IssueSchema), comments: listOf(CommentSchema) }),
      );
      if (!all)
        return { now, issues: data.issues.nodes, comments: data.comments.nodes, complete: true };
      const more = await rest(QUERIES.issues, issues, IssueSchema, data.issues);
      const talk = await rest(QUERIES.comments, comments, CommentSchema, data.comments);
      return {
        now,
        issues: more.nodes,
        comments: talk.nodes,
        complete: more.complete && talk.complete,
      };
    },
  };
}
