import { expect } from 'vitest';
import { idSchema } from '@koda/contracts/schemas/ids';
import type { GitCheckpoint } from '../code';
import { KodaError } from '../kernel';
import type { EngineHarness } from './runs/testing';
import { createGitSessions } from './checkpoints/git';

export function checkpointProject(h: EngineHarness, id: string) {
  const { conn } = h.db;
  const repoId = idSchema('rep').parse(
    conn.prepare('select repo_id from worktrees where id=?').pluck().get(id),
  );
  const target: { hostId: string | null } = { hostId: null };
  const reads: string[] = [];
  const snapshots: string[] = [];
  const restored: unknown[] = [];
  const forks: string[] = [];
  const flags = {
    stale: false,
    timeoutStart: false,
    timeoutEnd: false,
    conflict: false,
    locked: false,
    git: true,
  };
  let index = 0;
  let onEnd = async () => {};
  const projects: ReturnType<Parameters<typeof createGitSessions>[1]> = {
    sessionTarget(tree) {
      if (flags.stale) throw new KodaError('code.untrusted');
      return {
        worktreeId: tree,
        repoId,
        root: '/local',
        mainRoot: '/local',
        git: flags.git,
        hostId: target.hostId,
        format: 'sha256',
      };
    },
    async authorizeSession(tree) {
      return {
        ...projects.sessionTarget(tree),
        remoteHosts: ['origin.example'],
        valid: () => !flags.stale,
      };
    },
    async createCheckpoint(tree, { label, sessionId }): Promise<GitCheckpoint> {
      expect(tree).toBe(id);
      snapshots.push(label);
      const end = label === 'run-end';
      if (end) await onEnd();
      if (end ? flags.timeoutEnd : flags.timeoutStart)
        throw new KodaError('code.checkpoint_timeout');
      index++;
      return {
        ref: 'refs/koda/checkpoints/' + sessionId + '/' + index,
        treeSha: String(index).repeat(64),
        skipped: [
          { path: 'large', size: 20 * 1024 * 1024 },
          { path: 'vendor/', size: null },
        ],
      };
    },
    async withWriter(tree, fn) {
      expect(tree).toBe(id);
      flags.locked = true;
      try {
        return await fn();
      } finally {
        flags.locked = false;
      }
    },
    async changedPaths(tree, a, b) {
      expect(flags.locked).toBe(true);
      reads.push(tree, a, b);
      return ['edited', 'created'];
    },
    async restoreCheckpoint(tree, ref, input) {
      expect(flags.locked).toBe(true);
      restored.push({ tree, ref, ...input });
      if (flags.conflict) throw new KodaError('rewind.conflict');
      return [...input.paths];
    },
    async forkCheckpoint(tree, ref) {
      expect(tree).toBe(id);
      forks.push(ref);
      const copy = h.ids.next('wtr');
      h.db.write((tx) =>
        tx.conn
          .prepare(
            `insert into worktrees
      (id,repo_id,name,path,branch,base_branch,origin_kind,is_primary,state,created_at,updated_at)
      values(?,?,?,?,?,'main','checkpoint',0,'ready',0,0)`,
          )
          .run(copy, repoId, 'fork', '/test/' + copy, copy),
      );
      return {
        id: copy,
        repoId,
        name: 'fork',
        branch: 'fork',
        baseBranch: 'main',
        state: 'ready',
        status: 'idle',
        primary: false,
        added: 0,
        removed: 0,
        sessionIds: [],
        setupState: 'none',
      };
    },
  };
  const git = createGitSessions(h.core.ctx, () => projects);

  return {
    git,
    reads,
    snapshots,
    restored,
    forks,
    projects,
    repoId,
    target,
    mirror(runId: string) {
      const hostId = h.ids.next('hst');
      target.hostId = hostId;
      h.db.write(({ conn: db }) => {
        db.prepare('update repos set host_id=? where id=?').run(hostId, repoId);
        db.prepare('update runs set host_id=? where id=?').run(hostId, runId);
        db.prepare(
          "update sessions set host_id=?,mirror_of=?,sync_state='live' where id=(select session_id from runs where id=?)",
        ).run(hostId, h.ids.next('ses'), runId);
      });
      return hostId;
    },
    flags,
    delayEnd(fn: () => Promise<void>) {
      onEnd = fn;
    },
  };
}
