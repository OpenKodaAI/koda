import * as z from 'zod';
import { KodaError } from '../../kernel';
import { trackerLabels } from '../board';
import { markdownToAdf } from './adf-write';
import { JiraCommentSchema, MARKER } from './jira-issue';
import { toJiraPriority } from './mapping';
import { parsed } from './parse';
import { refParts, type SourceWrites, type TrackerHttp, type UpstreamValue } from './ports';

/** What a two-way link changes in Jira (L17 §5.10.3, §5.10.5). */

const LABEL_PAGE = 1_000;
const LABEL_PAGES = 5;
const COMMENT_PAGE = 100;
const COMMENT_PAGES = 20;

const Transitions = z.object({
  transitions: z.array(z.object({ id: z.string(), to: z.object({ id: z.string() }) })),
});
const Labels = z.object({ values: z.array(z.string()), isLast: z.boolean().default(true) });
const Comments = z.object({ comments: z.array(JiraCommentSchema) });
const OwnLabels = z.object({ fields: z.object({ labels: z.array(z.string()).default([]) }) });

export function jiraWrites(http: Pick<TrackerHttp, 'jira'>): SourceWrites {
  async function ask(
    accountId: string,
    request: Parameters<TrackerHttp['jira']>[1],
    signal: AbortSignal,
  ) {
    const answer = await http.jira(accountId, request, signal);
    if (answer === null) throw new KodaError('tasks.external_not_found');
    return answer;
  }

  async function labels(accountId: string, signal: AbortSignal): Promise<string[]> {
    const found: string[] = [];
    for (let page = 0; page < LABEL_PAGES; page += 1) {
      const query = {
        startAt: (page * LABEL_PAGE).toString(),
        maxResults: LABEL_PAGE.toString(),
      };
      const request = { path: '/rest/api/3/label', query };
      const answer = parsed(Labels, await ask(accountId, request, signal));
      found.push(...answer.values);
      if (answer.isLast || answer.values.length === 0) break;
    }
    return found;
  }

  async function moveTo(
    accountId: string,
    site: string,
    path: string,
    state: string,
    signal: AbortSignal,
  ) {
    const { transitions } = parsed(
      Transitions,
      await ask(accountId, { site, path: `${path}/transitions` }, signal),
    );
    const transition = transitions.find(({ to }) => to.id === state);
    if (!transition) return 'tasks.no_transition';
    const json = { transition: { id: transition.id } };
    await ask(accountId, { site, method: 'POST', path: `${path}/transitions`, json }, signal);
    return null;
  }

  async function bodyOf(
    accountId: string,
    site: string,
    path: string,
    change: Exclude<UpstreamValue, { field: 'state' }>,
    signal: AbortSignal,
  ): Promise<object> {
    switch (change.field) {
      case 'title':
        return { fields: { summary: change.value } };
      case 'description':
        return { fields: { description: markdownToAdf(change.value) } };
      case 'assignee':
        return { fields: { assignee: { accountId: change.value } } };
      case 'due':
        return { fields: { duedate: change.value } };
      case 'priority': {
        const name = toJiraPriority(change.value);
        return { fields: { priority: name === null ? null : { name } } };
      }
      default: {
        const request = { site, path, query: { fields: 'labels' } };
        const own = parsed(OwnLabels, await ask(accountId, request, signal)).fields.labels;
        const known = change.add.length > 0 ? await labels(accountId, signal) : [];
        const named = (list: readonly string[], name: string) =>
          list.find((label) => trackerLabels([label])[0] === name);
        const added = change.add.flatMap((name) => named(known, name) ?? []);
        if (added.length < change.add.length)
          throw new KodaError('rpc.invalid_input', { detail: 'the label is gone' });
        const removed = change.remove.flatMap((name) => named(own, name) ?? []);
        return {
          update: {
            labels: [...added.map((add) => ({ add })), ...removed.map((remove) => ({ remove }))],
          },
        };
      }
    }
  }

  return {
    async change(accountId, { id, ref }, change, signal) {
      const site = refParts(ref).siteId;
      const path = `/rest/api/3/issue/${encodeURIComponent(id)}`;
      if (change.field === 'state') return moveTo(accountId, site, path, change.value, signal);
      const json = await bodyOf(accountId, site, path, change, signal);
      await ask(accountId, { site, method: 'PUT', path, json }, signal);
      return null;
    },
    async comment(accountId, { issueId, ref, text, marker }, signal) {
      const answer = await ask(
        accountId,
        {
          site: refParts(ref).siteId,
          method: 'POST',
          path: `/rest/api/3/issue/${encodeURIComponent(issueId)}/comment`,
          json: { body: markdownToAdf(text), properties: [{ key: MARKER, value: marker }] },
        },
        signal,
      );
      return parsed(z.object({ id: z.string() }), answer).id;
    },
    async findComment(accountId, { issueId, ref, marker, since }, signal) {
      const path = `/rest/api/3/issue/${encodeURIComponent(issueId)}/comment`;
      const site = refParts(ref).siteId;
      for (let page = 0; page < COMMENT_PAGES; page += 1) {
        const query = {
          orderBy: '-created',
          expand: 'properties',
          startAt: (page * COMMENT_PAGE).toString(),
          maxResults: COMMENT_PAGE.toString(),
        };
        const { comments } = parsed(Comments, await ask(accountId, { site, path, query }, signal));
        const found = comments.find(({ properties }) =>
          properties?.some(({ key, value }) => key === MARKER && value === marker),
        );
        if (found) return found.id;
        if (comments.length < COMMENT_PAGE || comments.some(({ created }) => created < since))
          break;
      }
      return null;
    },
    labels: (accountId, _scopeId, signal) => labels(accountId, signal),
  };
}
