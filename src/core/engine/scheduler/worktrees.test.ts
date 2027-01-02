import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb, projectFixture } from '../../db/testing';
import { engineHarness, type EngineHarness } from '../runs/testing';

let h: EngineHarness;
beforeEach(() => {
  h = engineHarness(migratedTestDb());
});
afterEach(() => {
  h.core.scheduler.stop();
  h.close();
});
function session(worktreeId: string, name: string, permissionMode: 'plan' | 'ask' = 'ask') {
  const { agentId } = h.addAgent(name, { permissionMode });
  const id = h.extraConversation(agentId);
  h.db.write((tx) =>
    tx.conn.prepare('update conversations set worktree_id=? where id=?').run(worktreeId, id),
  );
  return id;
}
const complete = (runId: string) => h.core.transitions.apply(runId, 'final', 'system');
const blocked = { status: 'held', hold_reason: 'worktree-busy' };

describe('L20 AC 19 worktree writers', () => {
  it('holds another writer even during approval, allows read-only runs and releases on completion', () => {
    const tree = projectFixture(h);
    const first = h.send(session(tree, 'first'), 'one').runId;
    h.core.transitions.apply(first, 'approval_requested', 'system');
    const second = h.send(session(tree, 'second'), 'two').runId;
    expect(h.run(second)).toMatchObject(blocked);
    const reader = h.send(session(tree, 'reader', 'plan'), 'read').runId;
    expect(h.status(reader)).toBe('running');
    const other = h.send(session(projectFixture(h), 'other'), 'another tree').runId;
    expect(h.status(other)).toBe('running');
    h.core.transitions.apply(first, 'answered', 'local-desktop');
    h.core.scheduler.pass();
    expect(h.status(first)).toBe('running');
    expect(h.run(second)).toMatchObject(blocked);
    complete(first);
    h.core.scheduler.pass();
    expect(h.status(second)).toBe('running');
  });
  it('keeps the reservation while paused and frees it on a stop', () => {
    const tree = projectFixture(h);
    const first = h.send(session(tree, 'first'), 'step').runId;
    h.core.commands.pause(first, 'local-desktop');
    h.core.transitions.apply(first, 'step_boundary', 'system');
    expect(h.status(first)).toBe('paused');
    const second = h.send(session(tree, 'second'), 'next').runId;
    expect(h.run(second)).toMatchObject(blocked);
    h.core.commands.resume(first, 'local-desktop');
    h.core.scheduler.pass();
    expect(h.run(second)).toMatchObject(blocked);
    expect(h.status(first)).toBe('running');
    h.core.commands.stop({ runId: first }, 'local-desktop');
    h.core.scheduler.pass();
    expect(h.status(second)).toBe('running');
  });
  it.each([false, true])(
    'rechecks an interrupted writer on resume regardless of scan order (reverse=%s)',
    (reverse) => {
      const tree = projectFixture(h);
      const prior = h.send(session(tree, 'prior'), 'one').runId;
      h.core.transitions.apply(prior, 'quit', 'system');
      expect(h.status(prior)).toBe('interrupted');
      const active = h.send(session(tree, 'active'), 'two').runId;
      expect(h.status(active)).toBe('running');
      h.db.conn.pragma('reverse_unordered_selects = ' + (reverse ? 'ON' : 'OFF'));
      h.core.commands.resume(prior, 'local-desktop');
      h.core.scheduler.pass();
      expect(h.run(prior)).toMatchObject(blocked);
      expect(h.status(active)).toBe('running');
      complete(active);
      h.core.scheduler.pass();
      expect(h.status(prior)).toBe('running');
    },
  );
  it('reserves one writer when two held heads become eligible in the same pass', () => {
    const tree = projectFixture(h);
    h.setGlobalLimit(0);
    const ids = ['a', 'b'].map((name) => h.send(session(tree, name), name).runId);
    expect(ids.map((id) => h.status(id))).toEqual(['held', 'held']);
    h.setGlobalLimit(4);
    h.core.scheduler.pass();
    const running = ids.filter((id) => h.status(id) === 'running');
    expect(running).toHaveLength(1);
    expect(ids.map((id) => h.run(id))).toContainEqual(expect.objectContaining(blocked));
    for (const id of running) complete(id);
    h.core.scheduler.pass();
    expect(ids.map((id) => h.status(id)).sort()).toEqual(['completed', 'running']);
  });
});

describe('L20 AC 48: writers in folders without Git', () => {
  function at(path: string, git: 0 | 1, hostId: string | null = null) {
    const tree = projectFixture(h);
    h.db.write(({ conn }) => {
      conn.prepare('update worktrees set path=? where id=?').run(path, tree);
      conn
        .prepare(
          'update repos set path=?,git=?,host_id=? where id=(select repo_id from worktrees where id=?)',
        )
        .run(path, git, hostId, tree);
    });
    return tree;
  }
  const writes = (tree: string, name: string) => h.send(session(tree, name), name).runId;

  it('has one writer at a time, as a checkout has', () => {
    h.setGlobalLimit(9);
    const notes = at('/home/ada/notes', 0);
    const first = writes(notes, 'first');
    const second = writes(notes, 'second');
    expect(h.status(first)).toBe('running');
    expect(h.run(second)).toMatchObject(blocked);
    complete(first);
    h.core.scheduler.pass();
    expect(h.status(second)).toBe('running');
  });
  it('shares it with a project inside of it or around it, and with no other', () => {
    h.setGlobalLimit(9);
    const around = writes(at('/home/ada/work', 0), 'around');
    const inside = writes(at('/home/ada/work/app', 1), 'inside');
    const beside = writes(at('/home/ada/workshop', 0), 'beside');
    const away = writes(at('/home/ada/work/app', 0, 'hst_01ARZ3NDEKTSV4RRFFQ69G5FAV'), 'away');
    expect([around, beside, away].map((id) => h.status(id))).toEqual(Array(3).fill('running'));
    expect(h.run(inside)).toMatchObject(blocked);
    complete(around);
    h.core.scheduler.pass();
    expect(h.status(inside)).toBe('running');
  });
  it('lets a repository and one inside of it work side by side, as before', () => {
    h.setGlobalLimit(9);
    const outer = writes(at('/home/ada/mono', 1), 'outer');
    const inner = writes(at('/home/ada/mono/sub', 1), 'inner');
    expect([outer, inner].map((id) => h.status(id))).toEqual(['running', 'running']);
  });
});
