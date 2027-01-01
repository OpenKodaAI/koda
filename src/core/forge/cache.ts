import { idSchema } from '@koda/contracts/schemas/ids';
import * as z from 'zod';
import {
  PullRequestSchema,
  IssueSchema,
  PipelineSchema,
  type PullRequestView,
  type PipelineView,
  type IssueView,
} from '@koda/contracts/entities/forge';
import type { EventName, EventPayload } from '@koda/contracts/events';
import { publishEvent, type WriteTx } from '../db';
import type { SearchSource } from '../search';
import { json, parse, scope } from './protocol';
import type { Client } from './client';
import type { ForgeDeps } from './ports';
import { checkChange, retainDetail } from './pull-summary';
type Kind = 'pull' | 'issue' | 'pipeline';
function key(c: Client, id: string | number) {
  return scope(c.t) + ':' + id;
}
function read(d: ForgeDeps, repo: string, kind: Kind, k: string) {
  const data = d.db.conn
    .prepare('select payload_json from forge_objects where repo_id=? and kind=? and key=?')
    .pluck()
    .get(repo, kind, k);
  return typeof data === 'string' ? json(data) : null;
}
function store(
  c: Client,
  tx: WriteTx,
  kind: Kind,
  id: string | number,
  data: { updatedAt?: string; startedAt?: string; at?: string; attempt?: string },
  state: string,
  sha: string | null = null,
) {
  const payload = JSON.stringify(data),
    at = c.d.clock.now();
  const changed = tx.conn
    .prepare(
      `insert into forge_objects(repo_id,kind,key,state,head_sha,sort_at,payload_json,fetched_at)
 values(?,?,?,?,?,?,?,?) on conflict(repo_id,kind,key) do update set state=excluded.state,head_sha=excluded.head_sha,sort_at=excluded.sort_at,payload_json=excluded.payload_json,fetched_at=excluded.fetched_at where payload_json<>excluded.payload_json`,
    )
    .run(
      c.t.repoId,
      kind,
      key(c, id),
      state,
      sha,
      Date.parse(data.updatedAt ?? data.startedAt ?? data.at ?? ''),
      payload,
      at,
    );
  if (!changed.changes) return;
  c.d.feed.append(tx, [{ topic: kind + 's', entityId: c.t.repoId + '#' + id, op: 'upsert' }]);
  if (kind === 'pull')
    c.d.feed.append(tx, [{ topic: 'repos', entityId: c.t.repoId, op: 'invalidate' }]);
}
function emit<N extends EventName>(
  c: Client,
  tx: WriteTx,
  name: N,
  data: EventPayload<N> & { dedupKey: string },
) {
  if (
    !tx.conn
      .prepare("select 1 from events where name=? and entity_kind='forge' and entity_id=?")
      .get(name, data.dedupKey)
  )
    publishEvent(c.d, tx, name, 'system', data, { entityKind: 'forge', entityId: data.dedupKey });
}
const authors = z.object({
  agent_id: idSchema('agt').nullable(),
  worktree_id: idSchema('wtr').nullable(),
  branch: z.string(),
});
export function attribution(c: Client, n: number) {
  const a = c.d.db.conn
    .prepare('select * from koda_pulls where repo_id=? and number=?')
    .get(c.t.repoId, n);
  return a ? parse(authors, a) : null;
}
export function cachedPull(c: Client, n: number) {
  const data = read(c.d, c.t.repoId, 'pull', key(c, n));
  return data ? parse(PullRequestSchema, data) : null;
}
export function cachedIssue(c: Client, n: number) {
  const data = read(c.d, c.t.repoId, 'issue', key(c, n));
  return data ? parse(IssueSchema.extend({ at: z.string() }), data) : null;
}
export function cachedPipeline(c: Client, id: string) {
  const data = read(c.d, c.t.repoId, 'pipeline', key(c, id));
  return data ? parse(PipelineSchema.extend({ attempt: z.string() }), data) : null;
}
export function cachedThread(c: Client, threadId: string) {
  const rows = c.d.db.conn
    .prepare(
      `select key from forge_objects as f
 where repo_id=? and kind='pull' and key glob ? and exists(
 select 1 from json_each(f.payload_json,'$.comments') as t where json_extract(t.value,'$.threadId')=?
 ) limit 2`,
    )
    .pluck()
    .all(c.t.repoId, scope(c.t) + ':*', threadId);
  if (rows.length !== 1 || typeof rows[0] !== 'string') return null;
  return cachedPull(c, Number(rows[0].split(':')[1]));
}
export function savePull(c: Client, p: PullRequestView, detail?: { finished: string | undefined }) {
  c.check();
  const prev = cachedPull(c, p.number);
  if (prev && prev.updatedAt > p.updatedAt) return prev;
  const data = detail ? p : retainDetail(p, prev);
  const finished = detail?.finished;
  const meta = attribution(c, p.number);
  const base = {
    repoId: p.repoId,
    number: p.number,
    createdByKoda: !!meta,
    headSha: p.headSha,
    branch: p.sourceBranch,
    ...(meta?.agent_id ? { agentId: meta.agent_id } : {}),
    ...(meta?.worktree_id ? { worktreeId: meta.worktree_id } : {}),
  };
  const fields = {
    ...base,
    state: p.state,
    authorLogin: p.author.name,
    reviewDecision: p.reviewDecision,
  };
  const counts = { additions: p.added, deletions: p.removed };
  const dedup = (kind: string, suffix: string) => [p.repoId, kind, p.number, suffix].join(':');
  c.d.db.write((tx) => {
    store(c, tx, 'pull', p.number, data, p.state, p.headSha);
    if (!prev && ['open', 'draft'].includes(p.state))
      emit(c, tx, 'pr.opened', {
        ...fields,
        ...counts,
        draft: p.state === 'draft',
        dedupKey: dedup('pr.opened', 'created'),
      });
    if ((prev && prev.updatedAt !== p.updatedAt) || (prev && prev.headSha !== p.headSha))
      emit(c, tx, 'pr.updated', {
        ...fields,
        ...counts,
        dedupKey: dedup('pr.updated', p.headSha + ':' + p.updatedAt),
      });
    const transition =
      p.state === 'merged'
        ? 'pr.merged'
        : p.state === 'closed'
          ? 'pr.closed'
          : prev?.state === 'draft' && p.state === 'open'
            ? 'pr.ready_for_review'
            : undefined;
    if (transition && p.state !== prev?.state)
      emit(c, tx, transition, {
        ...fields,
        dedupKey: dedup(transition, p.state + ':' + p.updatedAt),
      });
    for (const r of p.reviewers) {
      if (
        r.state === 'pending' &&
        !prev?.reviewers.some((old) => old.state === 'pending' && old.name === r.name)
      )
        emit(c, tx, 'pr.review_requested', {
          ...fields,
          reviewer: r.name,
          dedupKey: dedup('pr.review_requested', r.name + ':' + p.updatedAt),
        });
    }
    for (const r of p.comments)
      if (r.review)
        emit(c, tx, 'pr.review_submitted', {
          ...fields,
          state: r.review === 'changes-requested' ? 'changes_requested' : r.review,
          reviewer: r.author.name,
          reviewId: r.id,
          dedupKey: dedup('pr.review_submitted', r.id),
        });
    const update = checkChange(data, prev);
    if (update) {
      publishEvent(c.d, tx, 'checks.updated', 'system', { ...base, state: update.state });
      if (update.final && finished)
        emit(c, tx, 'checks.completed', {
          ...base,
          state: update.final,
          dedupKey: dedup('checks.completed', [data.headSha, update.final, finished].join(':')),
        });
    }
  });
  return data;
}
export function saveIssue(c: Client, i: IssueView, at: string) {
  c.check();
  const old = read(c.d, i.repoId, 'issue', key(c, i.number));
  c.d.db.write((tx) => {
    store(c, tx, 'issue', i.number, { ...i, at }, i.state);
    const name = old ? 'issue.updated' : 'issue.opened';
    if (!old || parse(z.object({ at: z.string() }), old).at !== at)
      emit(c, tx, name, {
        repoId: i.repoId,
        authorLogin: i.author,
        number: i.number,
        createdByKoda: false,
        state: i.state,
        dedupKey: [i.repoId, name, i.number, old ? at : 'created'].join(':'),
      });
  });
}
export function savePipeline(c: Client, p: PipelineView, attempt: string) {
  c.check();
  c.d.db.write((tx) => {
    store(c, tx, 'pipeline', p.id, { ...p, attempt }, p.status, p.commitSha);
    if (p.status === 'failure')
      emit(c, tx, 'pipeline.failed', {
        repoId: p.repoId,
        createdByKoda: false,
        number: p.id,
        state: p.status,
        headSha: p.commitSha,
        branch: p.branch,
        dedupKey: [p.repoId, 'pipeline.failed', p.id, p.id, attempt].join(':'),
      });
  });
}
export function search(d: ForgeDeps): Omit<SearchSource, 'kind'> & { kind: 'pull' } {
  return {
    kind: 'pull',
    topic: 'pulls',
    *entityIds() {
      const entries = d.db.conn
        .prepare("select repo_id,key from forge_objects where kind='pull'")
        .all();
      for (const entry of entries) {
        const { repo_id, key } = parse(z.object({ repo_id: z.string(), key: z.string() }), entry);
        const t = d.resolve(repo_id);
        if (t && !t.expired && key.startsWith(scope(t) + ':'))
          yield repo_id + '#' + key.split(':')[1];
      }
    },
    document(id) {
      const [repo, n] = id.split('#');
      if (!repo || !n) return null;
      const t = d.resolve(repo);
      if (!t || t.expired) return null;
      const p = PullRequestSchema.safeParse(read(d, repo, 'pull', scope(t) + ':' + n));
      if (!p.success) return null;
      return {
        title: p.data.title,
        body: new TextDecoder().decode(Buffer.from(p.data.body).subarray(0, 4096), {
          stream: true,
        }),
        keywords: [
          '#' + p.data.number,
          p.data.author.name,
          p.data.sourceBranch,
          ...p.data.labels,
        ].join(' '),
        parentId: repo,
        updatedAt: Date.parse(p.data.updatedAt),
        hidden: false,
      };
    },
  };
}
