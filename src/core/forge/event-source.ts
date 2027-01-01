import * as z from 'zod';
import type { EventResource, EventSource, VendorEvent } from '../work/intake';
import { KodaError, type KodaErrorCode } from '../kernel';
import { savePull } from './cache';
import { Client } from './client';
import {
  issueItem,
  issueView,
  NAMES,
  pipelineEvent,
  pullEvent,
  release,
  StoredSchema,
  type Release,
} from './event-views';
import { register, remove, update } from './hooks';
import { issue } from './issues';
import { pipeline } from './pipelines';
import { fail, id, num, obj, parse, row, scope } from './protocol';
import { present, rawPull } from './pulls';
import type { Pool } from './quota';

/**
 * The repository events of L18 §5.7.1. A poll and a delivery both refresh the cache, which writes
 * the `pr.*`, `issue.*` and `pipeline.*` events once (§3.6). The source hands on what is new there.
 */

/** The visible lists get the rest of a small allowance. */
const RETRY = 5 * 60_000;
/** The provider's clock may be behind this computer's. */
const SKEW = 60_000;
const PREFIX = 'repo:';

const CursorSchema = z.object({
  /** The last forge event that was handed on. */
  seq: z.int(),
  /** What happened before is history that the cache only learned later. */
  since: z.number(),
  release: z.number().optional(),
});
type Cursor = z.infer<typeof CursorSchema>;

type Subject = { kind: 'pull' | 'issue' | 'pipeline'; id: string };
function subjectOf(headers: Readonly<Record<string, string | undefined>>, body: unknown) {
  const data = row(body);
  const at = (key: string) => row(data[key]);
  switch (headers['x-github-event'] ?? headers['x-gitlab-event'] ?? headers['x-event-key']) {
    case 'issues':
      return { kind: 'issue', id: id(at('issue').number) } as const;
    case 'pull_request':
    case 'pull_request_review':
      return { kind: 'pull', id: id(at('pull_request').number) } as const;
    case 'workflow_run':
      return { kind: 'pipeline', id: id(at('workflow_run').id) } as const;
    case 'Issue Hook':
      return { kind: 'issue', id: id(at('object_attributes').iid) } as const;
    case 'Merge Request Hook':
      return { kind: 'pull', id: id(at('object_attributes').iid) } as const;
    case 'Pipeline Hook':
      return { kind: 'pipeline', id: id(at('object_attributes').id) } as const;
    case 'pullrequest:created':
    case 'pullrequest:updated':
    case 'pullrequest:fulfilled':
    case 'pullrequest:rejected':
      return { kind: 'pull', id: id(at('pullrequest').id) } as const;
    default:
      return null;
  }
}

export function createEventSource(
  pool: Pool,
  refresh: (c: Client, resource: string) => Promise<void>,
): { source: EventSource } {
  const { db, clock, pullRun } = pool.deps;

  function client({ accountId, resource }: EventResource, signal: AbortSignal): Client {
    const c = new Client(pool, resource.slice(PREFIX.length), signal);
    if (c.t.accountId !== accountId) fail('integrations.account_mismatch');
    return c;
  }
  const head = () => num(db.conn.prepare('select coalesce(max(seq), 0) from events').pluck().get());
  /** The events that the cache wrote after `cursor`, for one subject or for all. */
  function collect(c: Client, resource: string, cursor: Cursor, only?: Subject): VendorEvent[] {
    const names: Partial<Record<string, string>> = NAMES[c.t.provider];
    const found = db.conn
      .prepare(
        `select name, payload from events
          where seq > ? and entity_kind = 'forge' and json_extract(payload, '$.repoId') = ?
          order by seq`,
      )
      .all(cursor.seq, c.t.repoId);
    const since = cursor.since - SKEW;
    const events: VendorEvent[] = [];
    const items = new Set<string>();
    for (const entry of found) {
      const { name, payload } = parse(z.object({ name: z.string(), payload: z.string() }), entry);
      const stored = StoredSchema.safeParse(JSON.parse(payload)).data;
      if (!stored) continue;
      const { number, dedupKey } = stored;
      const kind = name.startsWith('pr.') ? 'pull' : name.split('.')[0];
      if (only && (only.kind !== kind || only.id !== number)) continue;
      if (kind === 'issue' && !items.has(number)) {
        items.add(number);
        const item = issueItem(c, resource, number);
        if (item) events.push(item);
      }
      const event = names[name];
      if (event === undefined) continue;
      if (kind === 'issue') {
        const view = issueView(c, number);
        if (!view || view.createdAt < since) continue;
        const { fields, seen } = { fields: view.seen.fields, seen: view.seen };
        events.push({
          ...seen,
          kind: 'occurrence',
          event,
          key: dedupKey,
          occurredAt: view.createdAt,
          actor: { id: fields.author },
          resource,
          thread: number,
        });
        continue;
      }
      const seen =
        kind === 'pull'
          ? pullEvent(c, event, stored, since, pullRun)
          : pipelineEvent(c, number, since);
      if (seen)
        events.push({
          ...seen,
          kind: 'occurrence',
          event,
          key: dedupKey,
          resource,
          thread: number,
        });
    }
    return events;
  }

  const source: EventSource = {
    async poll(resource, cursor, signal, { events: wanted }) {
      const c = client(resource, signal);
      const names = Object.entries(NAMES[c.t.provider]);
      const kinds = new Set(
        names
          .filter(([, event]) => wanted.has(event))
          .map(([name]) =>
            name.startsWith('pr.') ? 'pulls' : name === 'pipeline.failed' ? 'pipelines' : 'issues',
          ),
      );
      if (wanted.has('issues.closed')) kinds.add('issues');
      const before = cursor === null ? null : parse(CursorSchema, JSON.parse(cursor));
      const releases: Release[] = [];
      try {
        for (const kind of kinds) {
          await refresh(c, kind);
          // The lists fall back to what they had. A watcher has to know that nothing was read.
          if (c.stale !== undefined) fail(c.stale as KodaErrorCode);
        }
        if (c.gh && wanted.has('release.published')) {
          const list = parse(z.array(obj).max(3000), await c.get('/releases?per_page=30'));
          releases.push(
            ...list.flatMap((raw) => release(c, resource.resource, raw) ?? []).reverse(),
          );
        }
      } catch (error) {
        const until = pool.until(c.t);
        if (!until || !(error instanceof KodaError) || error.code !== 'rpc.rate_limited')
          throw error;
        throw new KodaError('rpc.rate_limited', {
          params: { retryAfterMs: until - clock.now() },
        });
      }
      const now = clock.now();
      const start = before ?? { seq: head(), since: now };
      const newest = Math.max(start.release ?? 0, ...releases.map(({ at }) => at));
      const next: Cursor = {
        seq: head(),
        since: start.since,
        ...(wanted.has('release.published') ? { release: newest } : {}),
      };
      const { release: known } = start;
      return {
        events: before
          ? [
              ...collect(c, resource.resource, before),
              ...releases.filter(({ at }) => known !== undefined && at > known).map((r) => r.event),
            ]
          : issues(c, resource.resource),
        cursor: JSON.stringify(next),
        // The visible lists spend the same allowance.
        nextPollAt: pool.low(c.t) ? now + RETRY : 0,
      };
    },
    async ingest(resource, { headers, body, cursor }, signal) {
      const c = client(resource, signal);
      const data = row(body);
      if (headers['x-github-event'] === 'release') {
        const found =
          data.action === 'published' ? release(c, resource.resource, data.release) : null;
        return found ? [found.event] : [];
      }
      const subject = subjectOf(headers, body);
      if (!subject) return [];
      const from =
        cursor === null
          ? { seq: head(), since: clock.now() }
          : parse(CursorSchema, JSON.parse(cursor));
      try {
        if (subject.kind === 'issue') await issue(c, Number(subject.id));
        else if (subject.kind === 'pipeline') await pipeline(c, subject.id);
        else savePull(c, present(c, await rawPull(c, Number(subject.id))));
      } catch (error) {
        // Deleted, or hidden from this account. A refusal would make the vendor send it again.
        if (error instanceof KodaError && error.code === 'forge.not_found') return [];
        throw error;
      }
      const events = collect(c, resource.resource, from, subject);
      const closing = headers['x-github-event'] === 'issues' && data.action === 'closed';
      if (subject.kind !== 'issue') return events;
      const item = issueItem(c, resource.resource, subject.id, closing);
      return [...(item ? [item] : []), ...events.filter(({ kind }) => kind === 'occurrence')];
    },
    async registerHook(resource, hook, signal) {
      return { vendorHookId: await register(client(resource, signal), hook) };
    },
    updateHook: (resource, { vendorHookId, ...hook }, signal) =>
      update(client(resource, signal), vendorHookId, hook),
    removeHook: (resource, hookId, signal) => remove(client(resource, signal), hookId),
  };

  /** The issues known at the first look: what they are now is no news. */
  function issues(c: Client, resource: string): VendorEvent[] {
    const keys = db.conn
      .prepare("select key from forge_objects where kind = 'issue' and repo_id = ? and key glob ?")
      .pluck()
      .all(c.t.repoId, scope(c.t) + ':*') as string[];
    return keys.flatMap((key) => issueItem(c, resource, key.slice(key.indexOf(':') + 1)) ?? []);
  }

  return { source };
}
