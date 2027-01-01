import * as z from 'zod';
import type { EventSource, SourceDefinition, VendorEvent, VendorItem } from '../../work/intake';
import { linearApi, type LinearComment, type LinearIssue } from './linear-api';
import type { AccountEventDeps } from './ports';

/** Linear issues and comments of a team (L18 §5.7.1). */

const PREFIX = 'linear-team:';
/** Internal: the picker does not list it (L18 §5.7.3). */
export const ISSUE_CHANGED = 'issue.changed';

const CursorSchema = z.object({
  /** The newest `updatedAt` that was read, in Linear's time. */
  at: z.string(),
  /** What was read with that time or a later one: the next poll reads it again. */
  ids: z.array(z.string()),
});
type Cursor = z.infer<typeof CursorSchema>;

const WebhookSchema = z.object({
  action: z.enum(['create', 'update', 'remove']),
  type: z.string(),
  data: z.looseObject({ id: z.string() }),
  updatedFrom: z.looseObject({ updatedAt: z.iso.datetime().optional() }).optional(),
});
const WebhookComment = z.object({
  id: z.string(),
  body: z.string(),
  url: z.string().optional(),
  createdAt: z.iso.datetime(),
  user: z.object({ id: z.string(), name: z.string().optional() }).nullable().optional(),
  issue: z.object({ id: z.string(), title: z.string() }),
});

const ms = (iso: string) => Date.parse(iso);
const personOf = (person: { id: string; name?: string | undefined } | null | undefined) =>
  person ? { id: person.id, ...(person.name === undefined ? {} : { name: person.name }) } : null;

/** The times are compared as Linear wrote them, all in one format. */
const isNew = (cursor: Cursor, { id, createdAt }: { id: string; createdAt: string }) =>
  createdAt >= cursor.at && !cursor.ids.includes(id);

function issueBase(issue: LinearIssue, resource: string) {
  return {
    resource,
    item: { kind: 'issue', id: issue.id, key: issue.identifier, url: issue.url },
    thread: issue.id,
    title: issue.title,
    url: issue.url,
    fields: {
      status: issue.state?.name ?? null,
      assignee: issue.assignee?.name ?? issue.assignee?.id ?? null,
      label: (issue.labels?.nodes ?? []).map(({ name }) => name),
      author: issue.creator?.name ?? null,
      priority: issue.priority ?? null,
      team: issue.team.key ?? null,
    },
    raw: issue,
  };
}

/** `from` limits the history to what is new. Only the fields in `named` may have changed. */
function issueItem(
  issue: LinearIssue,
  resource: string,
  from: string,
  named?: { status: boolean; assignee: boolean },
): VendorItem {
  const recent = issue.history.nodes
    .filter(({ createdAt }) => createdAt >= from)
    .sort((a, b) => ms(a.createdAt) - ms(b.createdAt));
  const moved = recent.filter(
    ({ fromState, toState }) => (fromState ?? toState) && named?.status !== false,
  );
  const given = recent.filter(
    ({ fromAssignee, toAssignee }) => (fromAssignee ?? toAssignee) && named?.assignee !== false,
  );
  const newest = [moved.at(-1), given.at(-1)].flatMap((change) => change ?? []);
  const last = newest.sort((a, b) => ms(a.createdAt) - ms(b.createdAt)).at(-1);
  // The key must be the same on every path, so it takes the newest change of all that were read.
  const latest = (pick: (change: LinearIssue['history']['nodes'][number]) => unknown) =>
    [...issue.history.nodes]
      .filter((change) => pick(change))
      .sort((a, b) => ms(b.createdAt) - ms(a.createdAt))[0]?.id;
  const statusId = latest(({ fromState, toState }) => fromState ?? toState);
  const assigneeId = latest(({ fromAssignee, toAssignee }) => fromAssignee ?? toAssignee);
  return {
    ...issueBase(issue, resource),
    kind: 'item',
    occurredAt: last ? ms(last.createdAt) : ms(issue.updatedAt),
    actor: personOf(last?.actor),
    state: { status: issue.state?.name ?? null, assignee: issue.assignee?.id ?? null },
    version: String(ms(issue.updatedAt)),
    previous: {
      ...(moved[0] ? { status: moved[0].fromState?.name ?? null } : {}),
      ...(given[0] ? { assignee: given[0].fromAssignee?.id ?? null } : {}),
    },
    changeIds: {
      ...(statusId === undefined ? {} : { status: statusId }),
      ...(assigneeId === undefined ? {} : { assignee: assigneeId }),
    },
  };
}

const issueCreated = (issue: LinearIssue, resource: string): VendorEvent => ({
  ...issueBase(issue, resource),
  kind: 'occurrence',
  event: 'issue.created',
  key: `issue:${issue.id}:created`,
  occurredAt: ms(issue.createdAt),
  actor: personOf(issue.creator),
});

/** Tells the task sync to read the issue again (L17 §5.10.4). No trigger can ask for it. */
const issueChanged = (
  issue: { id: string; title: string; url?: string; createdAt?: string },
  resource: string,
  what: string,
  occurredAt: number,
): VendorEvent => ({
  kind: 'occurrence',
  event: ISSUE_CHANGED,
  key: `issue:${issue.id}:${what}`,
  occurredAt,
  actor: null,
  resource,
  item: { kind: 'issue', id: issue.id },
  thread: issue.id,
  title: issue.title,
  fields: { issue: issue.id, created: issue.createdAt ?? null },
  raw: { id: issue.id },
});
const changedAt = (issue: LinearIssue, resource: string) =>
  issueChanged(issue, resource, `changed:${ms(issue.updatedAt)}`, ms(issue.updatedAt));
/** Linear does not say whether a comment changes `updatedAt` of its issue. */
const talkedAt = (comment: LinearComment, resource: string) =>
  issueChanged(comment.issue, resource, `comment:${comment.id}`, ms(comment.createdAt));

function commentCreated(comment: LinearComment, resource: string): VendorEvent {
  const { id, issue, user, url } = comment;
  return {
    kind: 'occurrence',
    event: 'comment.created',
    key: `msg:${issue.id}:${id}`,
    occurredAt: ms(comment.createdAt),
    actor: personOf(user),
    resource,
    item: { kind: 'comment', id, ...(url === undefined ? {} : { url }) },
    thread: issue.id,
    title: issue.title,
    ...(url === undefined ? {} : { url }),
    fields: { author: user?.name ?? user?.id ?? null },
    raw: comment,
  };
}

export function linearSource(deps: AccountEventDeps): SourceDefinition {
  const teamOf = (resource: string) => resource.slice(PREFIX.length);
  /** Each event says its own team, so a watch of all teams serves a trigger of one. */
  const at = (team: string | undefined, resource: string) =>
    team === undefined ? resource : PREFIX + team;

  const adapter: EventSource = {
    async poll({ accountId, resource }, cursor, signal, interest) {
      const api = linearApi(deps, accountId, signal);
      const team = teamOf(resource);
      const own = team === '*' ? {} : { team: { id: { eq: team } } };
      const before = cursor === null ? null : CursorSchema.parse(JSON.parse(cursor));
      const synced = before !== null && interest.events.has(ISSUE_CHANGED);
      if (!before) deps.actors.set(accountId, await api.viewer());
      const since = before ? { updatedAt: { gte: before.at } } : {};
      const { issues, comments, complete, now } = await api.changes(
        { ...own, ...since },
        { ...(team === '*' ? {} : { issue: own }), ...since },
        before !== null,
      );
      const seen = [
        ...issues.map(({ id, updatedAt }) => ({ id, at: updatedAt })),
        ...comments.map(({ id, updatedAt, createdAt }) => ({ id, at: updatedAt ?? createdAt })),
      ];
      // The first look starts now, not at the newest change: an older comment is no news.
      const newest = before
        ? seen.reduce((max, value) => (value.at > max ? value.at : max), before.at)
        : new Date(now).toISOString();
      const next: Cursor = {
        at: newest,
        ids: [
          ...new Set([
            ...(before?.at === newest ? before.ids : []),
            ...seen.filter((value) => value.at >= newest).map(({ id }) => id),
          ]),
        ],
      };
      const events: { at: string; event: VendorEvent }[] = [];
      for (const issue of issues) {
        const place = at(issue.team.id, resource);
        const from = before?.at ?? issue.updatedAt;
        if (synced) events.push({ at: issue.updatedAt, event: changedAt(issue, place) });
        // What was archived or deleted is news for its task and for no trigger.
        if (issue.archivedAt) continue;
        if (before && isNew(before, issue))
          events.push({ at: issue.createdAt, event: issueCreated(issue, place) });
        events.push({ at: issue.updatedAt, event: issueItem(issue, place, from) });
      }
      for (const comment of comments)
        if (before && isNew(before, comment)) {
          const place = at(comment.issue.team?.id, resource);
          events.push({ at: comment.createdAt, event: commentCreated(comment, place) });
          if (synced) events.push({ at: comment.createdAt, event: talkedAt(comment, place) });
        }
      return {
        events: events.sort((a, b) => ms(a.at) - ms(b.at)).map(({ event }) => event),
        cursor: JSON.stringify(next),
        nextPollAt: 0,
        ...(before && !complete ? { gap: true } : {}),
      };
    },
    async ingest({ accountId, resource }, { body }, signal) {
      const parsed = WebhookSchema.safeParse(body);
      if (!parsed.success) return [];
      const { action, type, data, updatedFrom } = parsed.data;
      if (type === 'Comment') {
        const comment = WebhookComment.safeParse(data);
        return action === 'create' && comment.success
          ? [commentCreated(comment.data, resource), talkedAt(comment.data, resource)]
          : [];
      }
      if (type === 'Issue' && action === 'remove')
        return [issueChanged({ id: data.id, title: '' }, resource, 'removed', deps.clock.now())];
      if (type !== 'Issue') return [];
      // A delivery names no history entry, and the entry makes the key of both paths the same.
      const issue = await linearApi(deps, accountId, signal).issue(data.id);
      if (!issue) return [];
      const place = at(issue.team.id, resource);
      const changed = changedAt(issue, place);
      if (action === 'create')
        return [changed, issueCreated(issue, place), issueItem(issue, place, '~')];
      const named = {
        status: updatedFrom !== undefined && 'stateId' in updatedFrom,
        assignee: updatedFrom !== undefined && 'assigneeId' in updatedFrom,
      };
      return [changed, issueItem(issue, place, updatedFrom?.updatedAt ?? '~', named)];
    },
  };

  const fields = ['status', 'assignee', 'label', 'author', 'priority', 'team'];
  return {
    source: 'linear',
    events: [
      { name: 'issue.created', fields, scope: 'team', created: true },
      { name: 'issue.status_changed', fields, scope: 'team' },
      { name: 'issue.assigned', fields, scope: 'team' },
      { name: 'comment.created', fields: ['author'], scope: 'team', created: true },
    ],
    paths: { poll: true, webhook: false },
    adapter,
    needs: (accountId) => (deps.credentials.hasApi(accountId) ? undefined : 'api-credential'),
    resources: (_accountId, _event, scope) =>
      (scope?.ids.length ? scope.ids : ['*']).map((id) => PREFIX + id),
    changed: ({ field, to }) =>
      field === 'status'
        ? 'issue.status_changed'
        : field === 'assignee' && to !== null
          ? 'issue.assigned'
          : null,
    // No signature published by Linear could be reproduced yet, so it polls (R4111).
    webhook: { scheme: 'linear', recorded: false, secret: 'koda', koda: false },
  };
}
