import * as z from 'zod';
import type { EventSource, SourceDefinition, VendorEvent, VendorItem } from '../../work/intake';
import { malformed, send, vendorNow, withApi } from './http';
import type { AccountEventDeps } from './ports';

/** Issues of a Sentry organization (L18 §5.7.1). */

export const SENTRY = 'https://sentry.io';
const PREFIX = 'sentry-organization:';
/** Sentry has no list of status changes. The issues seen last are compared with what was stored. */
const PAGES = 3;
const PAGE = 100;

const slug = z.string().regex(/^[\w-]{1,100}$/);
export const OrganizationsSchema = z.array(z.looseObject({ slug }));
const IssueSchema = z.looseObject({
  id: z.string(),
  shortId: z.string().optional(),
  title: z.string(),
  status: z.string(),
  level: z.string().nullable().optional(),
  permalink: z.string().nullable().optional(),
  firstSeen: z.iso.datetime({ offset: true }),
  lastSeen: z.iso.datetime({ offset: true }),
  project: z.looseObject({ slug: z.string() }).optional(),
});
type Issue = z.infer<typeof IssueSchema>;
const WebhookSchema = z.object({
  action: z.string(),
  data: z.object({ issue: IssueSchema }),
});

/** `<url>; rel="next"; results="true"; cursor="…"` */
function nextCursor(link: string | null): string | null {
  const next = link?.split(/,\s*(?=<)/).find((part) => part.includes('rel="next"'));
  if (!next?.includes('results="true"')) return null;
  return /cursor="([\w:.-]+)"/.exec(next)?.[1] ?? null;
}

function base(issue: Issue, resource: string) {
  const url = issue.permalink ?? undefined;
  return {
    resource,
    actor: null,
    item: {
      kind: 'issue',
      id: issue.id,
      ...(issue.shortId === undefined ? {} : { key: issue.shortId }),
      ...(url === undefined ? {} : { url }),
    },
    thread: issue.id,
    title: issue.title,
    ...(url === undefined ? {} : { url }),
    fields: {
      status: issue.status,
      level: issue.level ?? null,
      project: issue.project?.slug ?? null,
    },
    raw: issue,
  };
}
const itemOf = (issue: Issue, resource: string): VendorItem => ({
  ...base(issue, resource),
  kind: 'item',
  occurredAt: null,
  state: { status: issue.status },
  version: null,
});
const created = (issue: Issue, resource: string): VendorEvent => ({
  ...base(issue, resource),
  kind: 'occurrence',
  event: 'issue.created',
  key: `issue:${issue.id}:created`,
  occurredAt: Date.parse(issue.firstSeen),
});

export function sentrySource(deps: AccountEventDeps): SourceDefinition {
  async function get<T>(
    accountId: string,
    signal: AbortSignal,
    path: string,
    schema: z.ZodType<T>,
    query: readonly (readonly [string, string])[] = [],
  ) {
    const secret = deps.credentials.api('sentry', accountId, SENTRY);
    const { data, headers } = await withApi(() =>
      send(deps, {
        origin: SENTRY,
        path,
        query,
        headers: { authorization: `Bearer ${secret}` },
        secret,
        signal,
      }),
    );
    const parsed = schema.safeParse(data);
    if (!parsed.success) throw malformed();
    return { data: parsed.data, headers };
  }
  async function organizations(accountId: string, resource: string, signal: AbortSignal) {
    const name = resource.slice(PREFIX.length);
    if (name !== '*') return [slug.parse(name)];
    const { data } = await get(accountId, signal, '/api/0/organizations/', OrganizationsSchema);
    return data.map((organization) => organization.slug);
  }

  const adapter: EventSource = {
    async poll({ accountId, resource }, cursor, signal) {
      const since = cursor === null ? null : Number(cursor);
      const events: VendorEvent[] = [];
      let now = deps.clock.now();
      for (const organization of await organizations(accountId, resource, signal)) {
        const place = PREFIX + organization;
        let next: string | null = null;
        for (let page = 0; page < PAGES; page += 1) {
          const { data, headers }: { data: Issue[]; headers: Headers } = await get(
            accountId,
            signal,
            `/api/0/organizations/${organization}/issues/`,
            z.array(IssueSchema),
            [
              ['sort', 'date'],
              // The list leaves out resolved issues unless the query is empty.
              ['query', ''],
              ['limit', String(PAGE)],
              ...(next === null ? [] : [['cursor', next] as const]),
            ],
          );
          if (events.length === 0) now = vendorNow(headers, now);
          for (const issue of data.toReversed()) {
            if (since !== null && Date.parse(issue.firstSeen) >= since)
              events.push(created(issue, place));
            events.push(itemOf(issue, place));
          }
          next = nextCursor(headers.get('link'));
          if (next === null) break;
        }
      }
      return { events, cursor: String(now), nextPollAt: 0 };
    },
    ingest({ resource }, { body }) {
      const parsed = WebhookSchema.safeParse(body);
      if (!parsed.success) return Promise.resolve([]);
      const { action, data } = parsed.data;
      const item = itemOf(data.issue, resource);
      return Promise.resolve(action === 'created' ? [created(data.issue, resource), item] : [item]);
    },
    async read({ accountId, resource }, itemId, signal) {
      for (const organization of await organizations(accountId, resource, signal)) {
        const path = `/api/0/organizations/${organization}/issues/${encodeURIComponent(itemId)}/`;
        const { data } = await get(accountId, signal, path, IssueSchema);
        return itemOf(data, PREFIX + organization);
      }
      return null;
    },
  };

  const fields = ['status', 'level', 'project'];
  return {
    source: 'sentry',
    changesFromSecondObservation: true,
    events: [
      { name: 'issue.created', fields, scope: 'organization', created: true },
      { name: 'issue.regressed', fields, scope: 'organization' },
      { name: 'issue.resolved', fields, scope: 'organization' },
    ],
    paths: { poll: true, webhook: false },
    adapter,
    needs: (accountId) => (deps.credentials.hasApi(accountId) ? undefined : 'api-credential'),
    resources: (_accountId, _event, scope) =>
      (scope?.ids.length ? scope.ids : ['*']).map((id) => PREFIX + id),
    changed: ({ from, to }) =>
      to === 'resolved' ? 'issue.resolved' : from === 'resolved' ? 'issue.regressed' : null,
    // Sentry publishes no example of a signature, so it polls (R4111).
    webhook: { scheme: 'sentry', recorded: false, secret: 'vendor', koda: false },
  };
}
