import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { idSchema } from '@koda/contracts/schemas/ids';
import { migratedTestDb, projectFixture } from '../../db/testing';
import { fakeHostRuns } from '../mirror/testing';
import { requireRun } from '../runs/rows';
import { createSessionsService } from '../runs/service';
import { engineHarness, type EngineHarness } from '../runs/testing';
import { checkpointProject } from '../worktrees.testing';

let h: EngineHarness;
let id: string;
let host: ReturnType<typeof fakeHostRuns>;
const principal = 'local-desktop';
const signal = new AbortController().signal;

beforeEach(() => {
  host = fakeHostRuns();
  h = engineHarness(migratedTestDb(), { hosts: host.port });
  id = projectFixture(h);
});
afterEach(async () => {
  h.core.scheduler.stop();
  await h.core.ctx.git?.drain();
  h.close();
});

function session(name: string, permissionMode: 'ask' | 'plan' = 'ask') {
  const { agentId } = h.addAgent(name, { permissionMode });
  const target = h.extraConversation(agentId);
  h.db.write((tx) =>
    tx.conn
      .prepare("UPDATE conversations SET kind='session',worktree_id=? WHERE id=?")
      .run(id, target),
  );
  return target;
}

function setup() {
  const project = checkpointProject(h, id);
  const { git } = project;
  h.core.ctx.git = git;
  const service = createSessionsService(h.core, (key) => h.conversations.get(key));
  const conversationId = session('writer');
  async function turn(text: string) {
    const sent = h.send(conversationId, text);
    await git.begin(sent.runId, signal);
    h.core.transitions.apply(sent.runId, 'final', 'system');
    git.leave(sent.runId);
    await git.drain();
    return sent;
  }
  return {
    conversationId,
    ...project,
    service,
    turn,
  };
}

describe('Git checkpoints and writer ownership', () => {
  it('ADR 0212: a run in a folder without Git takes no snapshot, and none later either', async () => {
    const s = setup();
    s.flags.git = false;
    await s.turn('first');
    const { runId } = h.send(s.conversationId, 'second');
    await s.git.begin(runId, signal);
    s.git.leave(runId);
    h.db.write((tx) =>
      tx.conn
        .prepare(
          `INSERT INTO steps(id,run_id,session_id,ord,kind,status,created_at)
           SELECT ?,id,session_id,0,'model','done',0 FROM runs WHERE id=?`,
        )
        .run(h.ids.next('stp'), runId),
    );
    // Somebody ran `git init` while the run waited.
    s.flags.git = true;
    await s.git.begin(runId, signal);
    h.core.transitions.apply(runId, 'final', 'system');
    s.git.leave(runId);
    await s.git.drain();
    expect(s.snapshots).toEqual([]);
    expect(h.db.conn.prepare('SELECT kind FROM checkpoints').all()).toEqual([]);
    await s.turn('third');
    expect(s.snapshots).toEqual(['run-start', 'run-end']);
  });
  it('L06 AC 21: records one start across reentry and keeps the last end tree through the rewind commit', async () => {
    const s = setup();
    const first = h.send(s.conversationId, 'first');
    await s.git.begin(first.runId, signal);
    s.git.leave(first.runId);
    await s.git.begin(first.runId, signal);
    h.core.transitions.apply(first.runId, 'final', 'system');
    s.git.leave(first.runId);
    await s.git.drain();
    await s.turn('next');
    expect(s.snapshots).toEqual(['run-start', 'run-end', 'run-start', 'run-end']);
    const checkpoint = h.db.conn
      .prepare('SELECT ref,end_ref,skipped_paths FROM checkpoints WHERE run_id=?')
      .get(first.runId) as { ref: string; end_ref: string; skipped_paths: string };
    expect(checkpoint.end_ref).toMatch(/\/2$/);
    expect(JSON.parse(checkpoint.skipped_paths)).toEqual([
      { path: 'large', size: 20 * 1024 * 1024 },
      { path: 'vendor/', size: null },
    ]);
    const result = await s.service.rewind(
      { conversationId: s.conversationId, toMessageId: first.messageId, files: 'restore' },
      principal,
    );
    expect(s.reads).toEqual([id, '1'.repeat(64), '4'.repeat(64)]);
    expect(s.restored).toEqual([
      {
        tree: id,
        ref: checkpoint.ref,
        endTreeSha: '4'.repeat(64),
        force: false,
        paths: ['edited', 'created'],
      },
    ]);
    // The files no checkpoint of the range holds, once each, so the dialog can name them (R4068).
    expect(result.value).toMatchObject({
      restoredPaths: ['edited', 'created'],
      skippedPaths: ['large', 'vendor/'],
      composerText: 'first',
    });
  });
  it('L06 AC 22: refuses conflicts before switching the transcript and passes a fresh digest to the final writer', async () => {
    const s = setup();
    const sent = await s.turn('one');
    const input = {
      conversationId: s.conversationId,
      toMessageId: sent.messageId,
      files: 'restore' as const,
    };
    s.flags.conflict = true;
    await expect(s.service.rewind(input, principal)).rejects.toMatchObject({
      code: 'rewind.conflict',
    });
    s.flags.conflict = false;
    const expectedConflictDigest = 'c'.repeat(64);
    await s.service.rewind({ ...input, force: true, expectedConflictDigest }, principal);
    expect(s.restored[1]).toMatchObject({ force: true, expectedConflictDigest });
  });
  it.each(['timeoutStart', 'timeoutEnd'] as const)(
    'L06 AC 22: %s leaves the run complete but forbids rewind restore',
    async (key) => {
      const s = setup();
      s.flags[key] = true;
      const sent = await s.turn('deadline');
      expect(h.status(sent.runId)).toBe('completed');
      await expect(
        s.service.rewind(
          { conversationId: s.conversationId, toMessageId: sent.messageId, files: 'restore' },
          principal,
        ),
      ).rejects.toMatchObject({ code: 'rewind.no_checkpoint' });
      expect(s.restored).toHaveLength(0);
    },
  );
  it('L06 AC 22: a retry cannot replace the expired start of the same user message', async () => {
    const s = setup();
    const { runId, messageId } = h.send(s.conversationId, 'first');
    await s.git.begin(runId, signal);
    const answer = h.core.writer.startAgentMessage(runId, requireRun(h.db, runId).agent_id);
    h.core.writer.delta(answer, 'text', 'first reply');
    h.core.writer.complete(answer, 'complete');
    h.core.transitions.apply(runId, 'final', 'system');
    s.git.leave(runId);
    await s.git.drain();
    h.clock.advance(14 * 86400000 + 1);
    const retried = await s.service.retry({ messageId: answer }, principal);
    const second = retried.value.runId;
    h.core.scheduler.pass();
    await s.git.begin(second, signal);
    h.core.transitions.apply(second, 'final', 'system');
    s.git.leave(second);
    await s.git.drain();
    await expect(
      s.service.rewind(
        { conversationId: s.conversationId, toMessageId: messageId, files: 'restore' },
        principal,
      ),
    ).rejects.toMatchObject({ code: 'rewind.no_checkpoint' });
    expect(s.restored).toHaveLength(0);
  });
  it('L09 §5.11: only the active run has access to the reviewed repository hosts', async () => {
    const s = setup();
    const { runId } = h.send(s.conversationId, 'access');
    expect(s.git.network(runId)).toBeUndefined();
    await s.git.begin(runId, signal);
    expect(s.git.network(runId)).toMatchObject({
      repoId: s.repoId,
      worktreeId: id,
      remoteHosts: ['origin.example'],
    });
    s.flags.stale = true;
    expect(s.git.network(runId)).toBeUndefined();
    s.flags.stale = false;
    s.git.leave(runId);
    expect(s.git.network(runId)).toBeUndefined();
  });
  it('L20 AC 19: the end checkpoint fences another writer while read-only work can start', async () => {
    const s = setup();
    let release!: () => void;
    const barrier = new Promise<void>((r) => {
      release = r;
    });
    s.delayEnd(() => barrier);
    let nextId: string;
    try {
      const first = h.send(s.conversationId, 'first');
      await s.git.begin(first.runId, signal);
      h.core.transitions.apply(first.runId, 'final', 'system');
      s.git.leave(first.runId);
      await Promise.resolve();
      nextId = h.send(session('blocked'), 'later').runId;
      expect(h.run(nextId)).toMatchObject({ status: 'held', hold_reason: 'worktree-busy' });
      const reader = h.send(session('read', 'plan'), 'read');
      await s.git.begin(reader.runId, signal);
      expect(h.status(reader.runId)).toBe('running');
      expect(s.snapshots).toEqual(['run-start', 'run-end']);
    } finally {
      release();
    }
    await s.git.drain();
    h.core.scheduler.pass();
    expect(h.status(nextId)).toBe('running');
  });
  it('L20 AC 39: fork a mirror checkpoint on its host and seed a separate session', async () => {
    const s = setup();
    const first = await s.turn('before');
    const hostId = s.mirror(first.runId);
    host.state.checkpoint = 'refs/koda/checkpoints/there/1';
    const copy = await s.service.fork({ fromMessageId: first.messageId }, principal);
    expect(s.forks).toEqual(['refs/koda/checkpoints/there/1']);
    expect(
      h.db.conn
        .prepare('select host_id,mirror_of,sync_state from sessions where conversation_id=?')
        .get(copy.value.id),
    ).toEqual({ host_id: hostId, mirror_of: null, sync_state: null });
  });
  it.each(['desktop', 'other host', 'pruned', 'other run target'] as const)(
    'L20 AC 39: refuse a mirror fork before dispatch on %s',
    async (reason) => {
      const s = setup();
      const { messageId, runId } = await s.turn('before');
      s.mirror(runId);
      host.state.checkpoint = reason === 'pruned' ? null : 'refs/koda/checkpoints/there/1';
      if (reason === 'other run target')
        h.db.write((tx) => tx.conn.prepare('update runs set host_id=null where id=?').run(runId));
      if (reason === 'desktop') s.target.hostId = null;
      if (reason === 'other host') s.target.hostId = h.ids.next('hst');
      await expect(s.service.fork({ fromMessageId: messageId }, principal)).rejects.toMatchObject({
        code: 'fork.invalid_point',
      });
      expect(s.forks).toEqual([]);
      expect(s.snapshots).toHaveLength(2);
    },
  );
  it.each(['host', 'repo', 'tree', 'session'] as const)(
    'L20 AC 39: do not publish a fork rebound during creation (%s)',
    async (reason) => {
      const s = setup();
      const { messageId, runId } = await s.turn('before');
      s.mirror(runId);
      host.state.checkpoint = 'refs/koda/checkpoints/there/1';
      const fork = s.projects.forkCheckpoint;
      s.projects.forkCheckpoint = async (...args) => {
        const copy = await fork(...args);
        if (reason === 'host') s.target.hostId = null;
        if (reason === 'session')
          h.db.write((tx) =>
            tx.conn
              .prepare('update sessions set mirror_of=? where conversation_id=?')
              .run(h.ids.next('ses'), s.conversationId),
          );
        if (reason === 'repo') return { ...copy, repoId: h.ids.next('rep') };
        if (reason === 'tree') return { ...copy, id: idSchema('wtr').parse(id) };
        return copy;
      };
      await expect(s.service.fork({ fromMessageId: messageId }, principal)).rejects.toMatchObject({
        code: 'fork.invalid_point',
      });
      expect(s.forks).toHaveLength(1);
      expect(h.db.conn.prepare("select id from conversations where origin='fork'").all()).toEqual(
        [],
      );
    },
  );
  it('uses the saved user checkpoint for a fork and binds the independent checkout', async () => {
    const s = setup();
    const first = await s.turn('before');
    const copy = await s.service.fork({ fromMessageId: first.messageId }, principal);
    expect(s.forks[0]).toMatch(/\/1$/);
    expect(copy.value.worktreeId).toBeDefined();
    expect(copy.value.worktreeId).not.toBe(id);
  });
});
