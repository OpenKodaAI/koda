import * as z from 'zod';
import { KodaError } from '../../kernel';
import { trackerLabels } from '../board';
import { filterOf, passes } from './linear-filter';
import { toLinearPriority } from './mapping';
import { FoundSchema, linearIssue, LINEAR_QUERIES, LinearIssueSchema } from './linear-queries';
import { keyIn, parsed } from './parse';
import type {
  SourceDirectory,
  SourceWrites,
  TrackerHttp,
  UpstreamScopeName,
  UpstreamValue,
} from './ports';

/** Linear over its GraphQL API (L17 §5.10.1). */

const LABEL_PAGES = 8;
const Named = z.object({ id: z.string(), name: z.string() });
const list = <T extends z.ZodType>(node: T) => z.object({ nodes: z.array(node) });

const SelfSchema = z.object({ viewer: Named, organization: z.object({ id: z.string() }) });
const TeamSchema = z.object({
  team: z
    .object({
      id: z.string(),
      name: z.string(),
      states: list(Named.extend({ type: z.string(), position: z.number().optional() })),
      members: list(Named),
    })
    .nullable(),
});
const pageInfo = z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() });
const LabelsSchema = z.object({ issueLabels: list(Named).extend({ pageInfo }) });
const TeamsSchema = z.object({
  teams: list(Named.extend({ key: z.string() })).extend({ pageInfo }),
});
const DoneSchema = z.object({ done: z.object({ success: z.literal(true) }) });

const refused = () => new KodaError('rpc.invalid_input', { detail: 'the tracker refused it' });

export function linearDirectory(http: Pick<TrackerHttp, 'linear'>): SourceDirectory {
  async function ask<T>(
    schema: z.ZodType<T>,
    accountId: string,
    query: string,
    variables: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
  ): Promise<T | null> {
    const answer = await http.linear(accountId, query, variables, signal);
    return answer === null ? null : parsed(schema, answer);
  }

  async function labels(accountId: string, teamId: string, signal: AbortSignal) {
    const filter = { or: [{ team: { id: { eq: teamId } } }, { team: { null: true } }] };
    const found: z.infer<typeof Named>[] = [];
    let after: string | null = null;
    for (let page = 0; page < LABEL_PAGES; page += 1) {
      const variables: Record<string, unknown> = { filter, after };
      const answer: z.infer<typeof LabelsSchema> | null = await ask(
        LabelsSchema,
        accountId,
        LINEAR_QUERIES.labels,
        variables,
        signal,
      );
      found.push(...(answer?.issueLabels.nodes ?? []));
      after = answer?.issueLabels.pageInfo.endCursor ?? null;
      if (answer?.issueLabels.pageInfo.hasNextPage !== true || after === null) break;
    }
    return found;
  }

  async function inputOf(
    accountId: string,
    scopeId: string,
    change: UpstreamValue,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    switch (change.field) {
      case 'title':
        return { title: change.value };
      case 'description':
        return { description: change.value };
      case 'state':
        return { stateId: change.value };
      case 'assignee':
        return { assigneeId: change.value };
      case 'priority':
        return { priority: toLinearPriority(change.value) };
      case 'due':
        return { dueDate: change.value };
      case 'labels': {
        const known = await labels(accountId, scopeId, signal);
        const idsOf = (names: readonly string[]) =>
          names.flatMap(
            (name) => known.find((label) => trackerLabels([label.name])[0] === name)?.id ?? [],
          );
        const added = idsOf(change.add);
        // One that was deleted there meanwhile has nothing to be set to.
        if (added.length < change.add.length) throw refused();
        return { addedLabelIds: added, removedLabelIds: idsOf(change.remove) };
      }
    }
  }

  const write: SourceWrites = {
    async change(accountId, { id, scopeId }, change, signal) {
      const input = await inputOf(accountId, scopeId, change, signal);
      const done = await ask(DoneSchema, accountId, LINEAR_QUERIES.update, { id, input }, signal);
      if (!done) throw new KodaError('tasks.external_not_found');
      return null;
    },
    async comment(accountId, { issueId, text, marker }, signal) {
      const input = { id: marker, issueId, body: text };
      const done = await ask(DoneSchema, accountId, LINEAR_QUERIES.comment, { input }, signal);
      if (!done) throw new KodaError('tasks.external_not_found');
      return marker;
    },
    async findComment(accountId, { marker }, signal) {
      const schema = z.object({ comment: z.object({ id: z.string() }).nullable() });
      const found = await ask(
        schema,
        accountId,
        LINEAR_QUERIES.findComment,
        { id: marker },
        signal,
      );
      return found?.comment?.id ?? null;
    },
    labels: async (accountId, scopeId, signal) =>
      (await labels(accountId, scopeId, signal)).map(({ name }) => name),
  };

  return {
    async self(accountId, signal) {
      const found = await ask(SelfSchema, accountId, LINEAR_QUERIES.self, {}, signal);
      if (!found) throw new KodaError('tasks.external_unparseable');
      return { ...found.viewer, siteId: found.organization.id };
    },
    async scopes(accountId, limit, signal) {
      const teams: UpstreamScopeName[] = [];
      let after: string | null = null;
      do {
        const variables: Record<string, unknown> = {
          first: Math.min(limit - teams.length, 250),
          after,
        };
        const page: z.infer<typeof TeamsSchema> | null = await ask(
          TeamsSchema,
          accountId,
          LINEAR_QUERIES.teams,
          variables,
          signal,
        );
        if (!page || page.teams.nodes.length === 0) break;
        teams.push(...page.teams.nodes);
        after = page.teams.pageInfo.hasNextPage ? page.teams.pageInfo.endCursor : null;
      } while (after !== null && teams.length < limit);
      return teams;
    },
    async scope(accountId, id, signal) {
      const team = (await ask(TeamSchema, accountId, LINEAR_QUERIES.team, { id }, signal))?.team;
      if (!team) return null;
      const states = [...team.states.nodes].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
      return {
        id: team.id,
        name: team.name,
        states: states.map(({ id: stateId, name, type }) => ({ id: stateId, name, type })),
        users: team.members.nodes,
      };
    },
    async read(accountId, id, signal) {
      const schema = z.object({ issue: LinearIssueSchema.nullable() });
      const found = await ask(schema, accountId, LINEAR_QUERIES.issue, { id }, signal);
      return found?.issue ? linearIssue(found.issue) : null;
    },
    async find(accountId, { text, scopeId, limit }, signal) {
      const key = keyIn(text);
      if (key !== undefined) {
        const issue = await this.read(accountId, key, signal);
        return issue && !(scopeId !== undefined && issue.scopeId !== scopeId)
          ? [{ ...issue, state: issue.state.name }]
          : [];
      }
      const schema = z.object({ found: list(FoundSchema) });
      const words = text.trim();
      const found =
        words === ''
          ? await ask(
              schema,
              accountId,
              LINEAR_QUERIES.latest,
              {
                first: limit,
                filter: scopeId === undefined ? {} : { team: { id: { eq: scopeId } } },
              },
              signal,
            )
          : await ask(
              schema,
              accountId,
              LINEAR_QUERIES.search,
              { term: words, team: scopeId ?? null, first: limit },
              signal,
            );
      return (found?.found.nodes ?? []).slice(0, limit).map((issue) => ({
        id: issue.id,
        ref: `linear:${issue.team.organization.id}:${issue.id}`,
        key: issue.identifier,
        title: issue.title,
        url: issue.url,
        state: issue.state.name,
      }));
    },
    checkFilter: (_accountId, _scopeId, filter) =>
      Promise.resolve().then(() => void filterOf(filter)),
    async matches(accountId, issue, filter, signal) {
      const wanted = filterOf(filter);
      const me = wanted.assignee === 'me' ? (await this.self(accountId, signal)).id : null;
      return passes(issue, wanted, me);
    },
    write,
  };
}
