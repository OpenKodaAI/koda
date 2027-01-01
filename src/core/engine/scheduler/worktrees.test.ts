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
