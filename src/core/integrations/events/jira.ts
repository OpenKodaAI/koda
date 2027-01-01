import * as z from 'zod';
import type { EventSource, SourceDefinition, VendorEvent } from '../../work/intake';
import { malformed } from './http';
import { jiraRequest, storedJira } from './jira-api';
import { ISSUE_CHANGED } from './linear';
import type { AccountEventDeps } from './ports';

/**
 * The changed issues of a Jira project, for the task sync (L17 §5.10.4). A comment changes
 * `updated` of its issue as well. No trigger can ask for the event (R4242).
 */

const PREFIX = 'jira-project:';
const PAGE = 100;
/** More than this since the last poll is too much to tell one by one. */
const PAGES = 40;
const MINUTE = 60_000;

const CursorSchema = z.object({
  /** The newest `updated` that was read. */
  at: z.number(),
  /** How far this computer's clock is behind the site's. */
  skew: z.number(),
});

const Time = z.string().transform((text, context) => {
  const at = Date.parse(text);
  if (Number.isFinite(at)) return at;
  context.addIssue({ code: 'custom', message: 'no time' });
  return z.NEVER;
});
const FoundSchema = z.object({
  issues: z.array(
    z.object({
      id: z.string(),
      key: z.string(),
      fields: z.object({ created: Time, updated: Time }),
    }),
  ),
  nextPageToken: z.string().nullish(),
});
type Found = z.infer<typeof FoundSchema>['issues'][number];

const changed = ({ id, key, fields }: Found, resource: string): VendorEvent => ({
  kind: 'occurrence',
  event: ISSUE_CHANGED,
  key: `issue:${id}:changed:${fields.updated}`,
  occurredAt: fields.updated,
  actor: null,
  resource,
  item: { kind: 'issue', id, key },
  thread: id,
  fields: { issue: id, created: new Date(fields.created).toISOString() },
  raw: { id, key },
});

export function jiraSource(deps: AccountEventDeps): SourceDefinition {
  const adapter: EventSource = {
    async poll({ accountId, resource }, cursor, signal) {
      const project = `"${resource.slice(PREFIX.length).replace(/["\\]/g, '\\$&')}"`;
      const before = cursor === null ? null : CursorSchema.parse(JSON.parse(cursor));
      const credential = storedJira(deps, accountId);
      async function page(jql: string, maxResults: number, token?: string) {
        const json = {
          jql,
          maxResults,
          fields: ['created', 'updated'],
          ...(token === undefined ? {} : { nextPageToken: token }),
        };
        const { data, now } = await jiraRequest(
          deps,
          credential,
          { method: 'POST', path: '/rest/api/3/search/jql', json },
          signal,
        );
        const found = FoundSchema.safeParse(data);
        if (!found.success) throw malformed();
        return { ...found.data, now };
      }
      const skewOf = (now: number) => now - deps.clock.now();
      if (!before) {
        const { now } = await page(`project = ${project} ORDER BY updated DESC`, 1);
        const next = { at: now, skew: skewOf(now) };
        return { events: [], cursor: JSON.stringify(next), nextPollAt: 0 };
      }
      // An absolute time would be read in the time zone of the person's profile. One minute more
      // covers what the search index had not seen, and another one the rounding.
      const since = deps.clock.now() + before.skew - before.at;
      const minutes = Math.max(0, Math.ceil(since / MINUTE)) + 2;
      const jql = `project = ${project} AND updated >= -${minutes}m ORDER BY updated ASC`;
      const issues: Found[] = [];
      let token: string | undefined;
      let now = 0;
      for (let count = 0; count < PAGES; count += 1) {
        const found = await page(jql, PAGE, token);
        issues.push(...found.issues);
        now = found.now;
        token = found.nextPageToken ?? undefined;
        if (token === undefined || found.issues.length === 0) break;
      }
      const at = Math.max(before.at, ...issues.map(({ fields }) => fields.updated));
      return {
        events: issues.map((issue) => changed(issue, resource)),
        cursor: JSON.stringify({ at, skew: skewOf(now) }),
        nextPollAt: 0,
        ...(token === undefined ? {} : { gap: true }),
      };
    },
    // Nobody can register a hook of Jira yet: no signature of an account was recorded (R4111).
    ingest: () => Promise.resolve([]),
  };
  return {
    source: 'jira',
    events: [],
    paths: { poll: true, webhook: false },
    minPollSeconds: 120,
    adapter,
    needs: (accountId) => (deps.credentials.hasApi(accountId) ? undefined : 'api-credential'),
  };
}
