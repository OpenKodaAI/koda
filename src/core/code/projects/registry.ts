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
import { alone, columns, facts, location, listed, remoteInfo } from './discovery';
import { refuseForbidden, surroundingsOf } from './plain';
import { recognition, startGit } from './recognise';
import { endForgeJob, reconcile } from './reconcile';
import { commands, inGroups, pathsOf } from './shared';

/** Writes the rows of a folder that is there now. One that is known stays as it is. */
export async function enrol(
  d: ProjectsDeps,
  c: Catalog,
  root: string,
  { principal, signal, profileId = null }: Enrolment,
) {
  const hostId = d.hostId ?? null;
  // A linked worktree of a project that is here opens that project.
  const known = d.db.conn
    .prepare(
      `select r.id from repos r join worktrees w on w.repo_id = r.id
        where w.path = ? and r.host_id is ? and (w.is_primary = 1 or w.state <> 'missing')
        order by w.is_primary desc limit 1`,
    )
    .pluck();
  const existing = () => {
    const id = known.get(root, hostId);
    return typeof id === 'string' ? { value: c.repo(id), changeSeq: d.feed.head() } : undefined;
  };
  const found = existing();
  if (found) return found;
  const actual = await facts(d, root, signal);
  if (!actual.git) await refuseForbidden(d, root);
  return d.db.write((tx) => {
    const other = existing();
    if (other) return other;
    const id = d.ids.next('rep'),
      now = d.clock.now();
    tx.conn
      .prepare(
        `insert into repos(id,host_id,path,name,owner,forge,forge_base_url,forge_project_id,git,
           object_format,default_branch,git_profile_id,created_at,updated_at)
         values(@id,@hostId,@root,@name,@owner,@forge,@forgeBase,@forgeProject,@git,
           @format,@base,@profileId,@now,@now)`,
      )
      .run({ id, hostId, root, profileId, now, ...columns(d, root, actual) });
    reconcile(d, c, tx, id, actual.trees);
    publishEvent(d, tx, 'repo.added', principal, { repoId: id });
    return { value: c.repo(id), changeSeq: c.feed(tx, id) };
  });
}
interface Enrolment {
  principal: Principal;
  signal?: AbortSignal | undefined;
  profileId?: string | null;
}
type Methods =
  | 'listHosts'
  | 'listRepos'
  | 'getRepo'
  | 'addProject'
  | 'startGit'
  | 'removeProject'
  | 'updateProject'
  | 'trustProject'
  | 'approveScripts'
  | 'confirmGitConfig';
export function registry(
  d: ProjectsDeps,
  c: Catalog,
  forget: (id: string) => void = () => {},
  recognise = recognition(d, c),
): Pick<ProjectService, Methods> {
  const opened = new Set<string>();
  const around = surroundingsOf(d);
  const here = d.db.conn.prepare('select id from repos where host_id is null').pluck();
  /** A list names a folder as it is now. A folder that does not answer stays as it was. */
  const lookAtAll = () =>
    inGroups(here.all() as string[], (id) => recognise.look(id).catch(() => false));
  return {
    ...approvals(d, c),
    startGit: startGit(d, c, recognise),
    listHosts: () => d.hosts(),
    async listRepos({ limit = 50, cursor }) {
      await lookAtAll();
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
      c.row(repoId);
      const place = d.hostId === undefined ? undefined : d.place?.(d.hostId);
      if (review) await place?.ready(signal);
      const look = async () => {
        const row = c.row(repoId);
        if (!d.allowed(row.path) || (await d.workspace.realpath(row.path)) !== row.path) return;
        await recognise.look(repoId, signal);
        recognise.follow(repoId);
        const { git } = c.row(repoId);
        if (git && c.trusted(row) && !opened.has(repoId) && !c.projects.busy(repoId)) {
          await c.projects
            .run(repoId, async () => {
              const w = c.primary(repoId);
              await c.authority(w, signal);
              await commands(d, w.root, signal)(['worktree', 'prune']);
              opened.add(repoId);
            })
            .catch(() => undefined);
        }
        const there = await d.workspace.lstat(row.path);
        const trees = !there ? [] : git ? await listed(d, row.path, signal) : alone(row.path);
        d.db.write((tx) => reconcile(d, c, tx, repoId, trees));
      };
      if (!place) await look();
      // What was last seen on a host is shown while it is away.
      else if (place.up())
        await look().catch((error: unknown) => {
          if (review || !isAway(error)) throw error;
        });
      const row = c.row(repoId);
      const away = place ? !place.up() : false;
      const folder = row.git || away ? undefined : await around(row.path);
      return {
        ...c.repo(repoId),
        forgeStatus: d.forge.status(repoId),
        ...(folder ? { folder } : {}),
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
          const { root } = c.mainCheckout(id);
          d.git.validate(input.remoteName, 'remote');
          info = remoteInfo(
            d,
            (
              await commands(
                d,
                root,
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
          tx.afterCommit(() => {
            opened.delete(repoId);
            recognise.release(repoId);
          });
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
