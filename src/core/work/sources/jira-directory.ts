import * as z from 'zod';
import { isKodaError, KodaError } from '../../kernel';
import {
  ISSUE_FIELDS,
  jiraIssue,
  JiraCommentSchema,
  JiraIssueSchema,
  JiraStatusSchema,
  JiraUserSchema,
} from './jira-issue';
import { clauseOf, quoted } from './jira-jql';
import { jiraWrites } from './jira-writes';
import { keyIn, parsed } from './parse';
import type {
  FoundIssue,
  JiraRequest,
  SourceDirectory,
  TrackerHttp,
  UpstreamScopeName,
  UpstreamState,
} from './ports';

/** Jira Cloud over its REST API v3 (L17 §5.10.1). */

const COMMENTS = '50';
const USERS = '1000';
/** The most projects that one page can have. */
const PROJECTS = 100;

const Project = z.object({ id: z.string(), key: z.string(), name: z.string() });
const Projects = z.object({ values: z.array(Project), isLast: z.boolean() });
const Statuses = z.array(z.object({ statuses: z.array(JiraStatusSchema) }));
const Found = z.object({
  issues: z.array(
    z.object({
      id: z.string(),
      key: z.string().min(1).max(64),
      fields: z.object({ summary: z.string(), status: z.object({ name: z.string() }) }),
    }),
  ),
});

export function jiraDirectory(http: Pick<TrackerHttp, 'jira' | 'jiraSite'>): SourceDirectory {
  const ask = async <T>(
    schema: z.ZodType<T>,
    accountId: string,
    request: JiraRequest,
    signal: AbortSignal,
  ): Promise<T | null> => {
    const answer = await http.jira(accountId, request, signal);
    return answer === null ? null : parsed(schema, answer);
  };
  const search = async (accountId: string, jql: string, limit: number, signal: AbortSignal) =>
    (
      await ask(
        Found,
        accountId,
        {
          method: 'POST',
          path: '/rest/api/3/search/jql',
          json: { jql, maxResults: limit, fields: ['summary', 'status'] },
        },
        signal,
      )
    )?.issues ?? [];

  async function filtered(accountId: string, jql: string, signal: AbortSignal) {
    try {
      return await search(accountId, jql, 1, signal);
    } catch (error) {
      if (isKodaError(error) && error.code === 'rpc.invalid_input')
        throw new KodaError('tasks.invalid_filter');
      throw error;
    }
  }

  return {
    site: (accountId) => http.jiraSite(accountId),
    async self(accountId, signal) {
      const user = await ask(JiraUserSchema, accountId, { path: '/rest/api/3/myself' }, signal);
      if (!user) throw new KodaError('tasks.external_unparseable');
      return { id: user.accountId, name: user.displayName, siteId: http.jiraSite(accountId) };
    },
    async scopes(accountId, limit, signal) {
      const projects: UpstreamScopeName[] = [];
      for (let last = false; !last && projects.length < limit;) {
        const query = {
          orderBy: 'name',
          startAt: projects.length.toString(),
          maxResults: PROJECTS.toString(),
        };
        const request = { path: '/rest/api/3/project/search', query };
        const page = await ask(Projects, accountId, request, signal);
        projects.push(...(page?.values ?? []));
        last = page === null || page.isLast || page.values.length === 0;
      }
      return projects;
    },
    async scope(accountId, scopeId, signal) {
      const path = `/rest/api/3/project/${encodeURIComponent(scopeId)}`;
      const project = await ask(Project, accountId, { path }, signal);
      if (!project) return null;
      const types = await ask(Statuses, accountId, { path: `${path}/statuses` }, signal);
      const people = {
        path: '/rest/api/3/user/assignable/search',
        query: { project: project.key, maxResults: USERS },
      };
      const users = await ask(z.array(JiraUserSchema), accountId, people, signal);
      const states = new Map<string, UpstreamState>();
      for (const { id, name, statusCategory } of (types ?? []).flatMap(({ statuses }) => statuses))
        states.set(id, { id, name, type: statusCategory.key });
      return {
        id: project.id,
        name: project.name,
        states: [...states.values()],
        users: (users ?? []).map(({ accountId: id, displayName: name }) => ({ id, name })),
      };
    },
    async read(accountId, idOrKey, signal) {
      const path = `/rest/api/3/issue/${encodeURIComponent(idOrKey)}`;
      const query = { fields: ISSUE_FIELDS, expand: 'changelog' };
      const issue = await ask(JiraIssueSchema, accountId, { path, query }, signal);
      if (!issue) return null;
      const newest = { orderBy: '-created', maxResults: COMMENTS, expand: 'properties' };
      const talk = await ask(
        z.object({ comments: z.array(JiraCommentSchema) }),
        accountId,
        { path: `/rest/api/3/issue/${encodeURIComponent(issue.id)}/comment`, query: newest },
        signal,
      );
      return jiraIssue(http.jiraSite(accountId), issue, talk?.comments ?? []);
    },
    async find(accountId, { text, scopeId, limit }, signal) {
      const site = http.jiraSite(accountId);
      const words = text.trim();
      const key = keyIn(words);
      const clauses = [
        ...(scopeId === undefined ? [] : [`project = ${quoted(scopeId)}`]),
        ...(key !== undefined
          ? [`key = ${quoted(key)}`]
          : words === ''
            ? []
            : [`text ~ ${quoted(words)}`]),
      ];
      // Jira refuses a search without a condition.
      const where = clauses.length > 0 ? clauses.join(' AND ') : 'updated >= -365d';
      let found: Awaited<ReturnType<typeof search>>;
      try {
        found = await search(accountId, `${where} ORDER BY updated DESC`, limit, signal);
      } catch (error) {
        // That is how it answers a key that nobody has.
        if (key !== undefined && isKodaError(error) && error.code === 'rpc.invalid_input')
          return [];
        throw error;
      }
      return found.slice(0, limit).map((issue): FoundIssue => ({
        id: issue.id,
        ref: `jira:${site}:${issue.id}`,
        key: issue.key,
        title: issue.fields.summary,
        url: `https://${site}/browse/${issue.key}`,
        state: issue.fields.status.name,
      }));
    },
    async checkFilter(accountId, scopeId, filter, signal) {
      const clause = clauseOf(filter);
      if (clause !== '')
        await filtered(accountId, `project = ${quoted(scopeId)} AND (${clause})`, signal);
    },
    async matches(accountId, issue, filter, signal) {
      const clause = clauseOf(filter);
      if (clause === '') return true;
      const jql = `id = ${quoted(issue.id)} AND (${clause})`;
      return (await filtered(accountId, jql, signal)).some(({ id }) => id === issue.id);
    },
    write: jiraWrites(http),
  };
}
