import { isAway } from './lost-reply';
import type { Principal } from '@koda/contracts/principal';
import { KodaError } from '../../kernel';
import { publishEvent, type WriteTx } from '../../db';
import type { ProjectService } from '../ports';
import type { ProjectsDeps } from './ports';
import { grant, type Catalog } from './catalog';
import { setRetention, writeSelection } from './retention';
import { identity } from './profiles';
import { approvals, preview } from './review';
import { discovery, location, listed, slug, remoteInfo } from './discovery';
import { commands, pathsOf } from './shared';

export function limits(tx: WriteTx, id: string) {
  const rows = tx.conn.prepare('select repo_id from worktrees').pluck().all();
  if (rows.length >= 200 || rows.filter((v) => v === id).length >= 50)
    throw new KodaError('worktree.limit');
}
/** The rows of the checkouts follow what Git lists. */
export function reconcile(
  d: ProjectsDeps,
  c: Catalog,
  tx: WriteTx,
  id: string,
  actual: Awaited<ReturnType<typeof listed>>,
) {
  const r = c.row(id),
    now = d.clock.now();
  const known = c.trees(id);
  for (const t of known) {
    if (!actual.some((a) => a.path === t.path) && t.state === 'ready' && !c.busy(t.id)) {
      tx.conn
        .prepare("update worktrees set state='missing',updated_at=? where id=?")
        .run(now, t.id);
      c.feed(tx, id, t.id);
    }
  }
  for (const a of actual) {
    const existing = known.find((t) => t.path === a.path);
    if (existing) {
      if (
        existing.state === 'missing' ||
        existing.state === 'failed' ||
        existing.branch !== a.branch
      ) {
        tx.conn
          .prepare(
            "update worktrees set state=case when state in ('missing','failed') then 'ready' else state end,branch=?,updated_at=? where id=?",
          )
          .run(a.branch, now, existing.id);
        c.feed(tx, id, existing.id);
      }
      continue;
    }
    limits(tx, id);
    const primary = a.path === r.path;
    const tree = d.ids.next('wtr');
    const name = primary ? 'primary' : slug(pathsOf(d).basename(a.path)) || 'tree';
    const taken = tx.conn
      .prepare('select 1 from worktrees where repo_id=? and name=?')
      .get(id, name);
    tx.conn
      .prepare(
        "insert into worktrees(id,repo_id,name,path,branch,base_branch,is_primary,origin_kind,state,created_at,updated_at) values(?,?,?,?,?,?,?,?,'ready',?,?)",
      )
      .run(
        tree,
        id,
        taken ? tree.toLowerCase() : name,
        a.path,
        a.branch,
        r.default_branch,
        Number(primary),
        primary ? 'primary' : 'ref',
        now,
        now,
      );
    c.feed(tx, id, tree);
  }
}
/** Writes the rows of a repository that is there now. One that is known stays as it is. */
export async function enrol(
  d: ProjectsDeps,
  c: Catalog,
  root: string,
  { principal, signal, profileId = null }: Enrolment,
) {
  const { format, info, base } = await discovery(d, root, signal);
  const trees = await listed(d, root, signal);
  const hostId = d.hostId ?? null;
  return d.db.write((tx) => {
    const exists = tx.conn
      .prepare('select id from repos where path=? and host_id is ?')
      .pluck()
      .get(root, hostId);
    if (typeof exists === 'string') return { value: c.repo(exists), changeSeq: d.feed.head() };
    const id = d.ids.next('rep'),
      now = d.clock.now();
    tx.conn
      .prepare(
        'insert into repos(id,host_id,path,name,owner,forge,forge_base_url,forge_project_id,object_format,default_branch,git_profile_id,created_at,updated_at) values(?,?,?,?,?,?,?,?,?,?,?,?,?)',
      )
      .run(
        id,
        hostId,
        root,
        info?.name ?? pathsOf(d).basename(root),
        info?.owner ?? 'local',
        info?.forge ?? 'local',
        info?.base ?? null,
        info?.project ?? null,
        format,
        base ?? trees[0]?.branch,
        profileId,
        now,
        now,
      );
    reconcile(d, c, tx, id, trees);
    publishEvent(d, tx, 'repo.added', principal, { repoId: id });
    return { value: c.repo(id), changeSeq: c.feed(tx, id) };
  });
}
interface Enrolment {
  principal: Principal;
  signal?: AbortSignal | undefined;
  profileId?: string | null;
}
/** The sync job of a project ends with what it read (L20 §4.4, R4667). */
function endForgeJob(d: ProjectsDeps, tx: WriteTx, repoId: string) {
  const id = 'forge:' + repoId;
  const { changes } = tx.conn.prepare('delete from sync_jobs where id=?').run(id);
  if (changes > 0) publishEvent(d, tx, 'sync_job.changed', 'system', { id });
}
type Methods =
  | 'listHosts'
  | 'listRepos'
  | 'getRepo'
  | 'addProject'
  | 'removeProject'
  | 'updateProject'
  | 'trustProject'
  | 'approveScripts'
  | 'confirmGitConfig';
export function registry(
  d: ProjectsDeps,
  c: Catalog,
  forget: (id: string) => void = () => {},
): Pick<ProjectService, Methods> {
  const opened = new Set<string>();
  return {
    ...approvals(d, c),
    listHosts: () => d.hosts(),
    listRepos({ limit = 50, cursor }) {
      const ids = d.db.conn
        .prepare('select id from repos where id>? order by id limit ?')
        .pluck()
        .all(cursor ?? '', limit + 1) as string[];
      return {
        items: ids.slice(0, limit).map(c.repo),
        nextCursor: ids.length > limit ? (ids[limit - 1] ?? null) : null,
      };
    },
    async getRepo({ repoId, preview: review }, { signal, principal }) {
      if (review && principal !== 'local-desktop')
        throw new KodaError('rpc.forbidden', { params: { reason: 'local_only' } });
      const row = c.row(repoId);
      const place = d.hostId === undefined ? undefined : d.place?.(d.hostId);
      if (review) await place?.ready(signal);
      const look = async () => {
        if (!d.allowed(row.path) || (await d.workspace.realpath(row.path)) !== row.path) return;
        if (c.trusted(row) && !opened.has(repoId) && !c.projects.busy(repoId)) {
          await c.projects
            .run(repoId, async () => {
              const w = c.primary(repoId);
              await c.authority(w, signal);
              await commands(d, w.root, signal)(['worktree', 'prune']);
              opened.add(repoId);
            })
            .catch(() => undefined);
        }
        const trees = (await d.workspace.lstat(row.path)) ? await listed(d, row.path, signal) : [];
        d.db.write((tx) => reconcile(d, c, tx, repoId, trees));
      };
      if (!place) await look();
      // What was last seen on a host is shown while it is away.
      else if (place.up())
        await look().catch((error: unknown) => {
          if (review || !isAway(error)) throw error;
        });
      return {
        ...c.repo(repoId),
        forgeStatus: d.forge.status(repoId),
        ...(review ? { preview: await preview(d, c, row, signal) } : {}),
      };
    },
    async addProject(input, { clientId, signal, principal }) {
      if (d.hostId !== undefined) await d.place?.(d.hostId).ready(signal);
      return enrol(d, c, await location(d, input, clientId, signal), { principal, signal });
    },
    updateProject(input, { signal }) {
      const id = input.repoId;
      return c.projects.run(id, async () => {
        const r = c.row(id);
        let info: ReturnType<typeof remoteInfo>;
        if (input.remoteName) {
          d.git.validate(input.remoteName, 'remote');
          info = remoteInfo(
            d,
            (
              await commands(
                d,
                c.primary(id).root,
                signal,
              )(['remote', 'get-url', '--end-of-options', input.remoteName])
            ).text,
          );
        }
        const profile = input.gitProfileId === undefined ? r.git_profile_id : input.gitProfileId;
        const host = input.remoteName ? (info?.forge ?? 'local') : r.forge;
        if (profile) identity(d, profile, host);
        const update = (tx: WriteTx) => {
          const { cleanup } = input;
          if (cleanup)
            setRetention(tx, c.tree(cleanup.worktreeId), id, cleanup.keep, d.clock.now());
          for (const agent of [input.ciAgentId, input.reviewerAgentId])
            if (agent && !tx.conn.prepare('select 1 from agents where id=?').get(agent))
              throw new KodaError('agent.not_found');
          if (input.remoteName)
            tx.conn
              .prepare(
                'update repos set remote_name=?,forge=?,forge_base_url=?,forge_project_id=?,owner=?,name=? where id=?',
              )
              .run(
                input.remoteName,
                host,
                info?.base ?? null,
                info?.project ?? null,
                info?.owner ?? 'local',
                info?.name ?? pathsOf(d).basename(r.path),
                id,
              );
          if (input.remoteName && host === 'local') endForgeJob(d, tx, id);
          tx.conn
            .prepare(
              'update repos set git_profile_id=?,ci_agent_id=?,reviewer_agent_id=?,updated_at=? where id=?',
            )
            .run(
              profile,
              input.ciAgentId === undefined ? r.ci_agent_id : input.ciAgentId,
              input.reviewerAgentId === undefined ? r.reviewer_agent_id : input.reviewerAgentId,
              d.clock.now(),
              id,
            );
          return { value: c.repo(id), changeSeq: c.feed(tx, id, cleanup?.worktreeId) };
        };
        return writeSelection(d, update, id);
      });
    },
    removeProject({ repoId }, { principal }) {
      return c.projects.run(repoId, async () => {
        const r = c.row(repoId);
        function remove(tx: WriteTx) {
          for (const t of c.trees(repoId)) {
            if (c.busy(t.id)) throw new KodaError('code.worktrees_active');
            tx.conn.prepare('delete from review_notes where scope=?').run(t.id);
            c.feed(tx, repoId, t.id, true);
            tx.afterCommit(() => forget(t.id));
          }
          tx.conn.prepare('delete from review_notes where scope glob ?').run('pr:' + repoId + '#*');
          tx.conn.prepare('delete from repos where id=?').run(repoId);
          endForgeJob(d, tx, repoId);
          tx.afterCommit(() => opened.delete(repoId));
          publishEvent(d, tx, 'repo.removed', principal, { repoId: r.id });
          return { value: { ok: true as const }, changeSeq: c.feed(tx, repoId, undefined, true) };
        }
        return r.trust === 'trusted'
          ? d.trust.revoke(r.path, principal, remove, grant(r))
          : d.db.write(remove);
      });
    },
  };
}
