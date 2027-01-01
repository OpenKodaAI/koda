import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { engineHarness, type EngineHarness } from './testing';

let h: EngineHarness;
let agentId: string;
let conversationId: string;
beforeEach(() => {
  h = engineHarness(migratedTestDb());
  ({ agentId, conversationId } = h.addAgent('Ada', { taskLimit: 8 }));
});
afterEach(() => h.close());

/** A child run of `parentId` in a new conversation (a worker, L19). */
function child(parentId: string, rootId: string): string {
  const cnv = h.extraConversation(agentId);
  const { runId } = h.send(cnv, 'sub task');
  h.db.write((tx) =>
    tx.conn
      .prepare('update runs set parent_run_id = ?, root_run_id = ? where id = ?')
      .run(parentId, rootId, runId),
  );
  return runId;
}

describe('run commands (L06 §3.2, §5.5)', () => {
  it('L06 AC 44: stopping a root run cancels every non-terminal run of its tree', () => {
    const root = h.send(conversationId, 'lead').runId;
    const a = child(root, root);
    const b = child(a, root);
    const done = child(root, root);
    h.core.transitions.apply(done, 'final', 'system');
    const unrelated = h.send(h.extraConversation(agentId), 'other').runId;
    h.core.commands.stop({ runId: root }, 'local-desktop');
    expect([root, a, b].map(h.status)).toEqual(['cancelled', 'cancelled', 'cancelled']);
    expect(h.status(done)).toBe('completed');
    expect(h.status(unrelated)).toBe('running');
    const aborted = h.driverCalls.filter((c) => c.kind === 'abort').map((c) => c.runId);
    expect(aborted.sort()).toEqual([root, a, b].sort());
  });

  it('L06 AC 55: a user stop stores run.user_stopped; a system stop and the stopped children do not', () => {
    const root = h.send(conversationId, 'lead').runId;
    const sub = child(root, root);
    h.core.commands.stop({ runId: root }, 'local-desktop');
    expect(h.run(root)).toMatchObject({ status: 'cancelled', error_code: 'run.user_stopped' });
    expect(h.run(sub)).toMatchObject({ status: 'cancelled', error_code: null });

    const next = h.send(conversationId, 'again').runId;
    h.core.commands.stop({ runId: next }, 'system');
    expect(h.run(next)).toMatchObject({ status: 'cancelled', error_code: null });

    const device = h.send(conversationId, 'phone').runId;
    h.core.commands.stop({ conversationId }, 'device:dev_1');
    expect(h.run(device)).toMatchObject({ status: 'cancelled', error_code: 'run.user_stopped' });
    expect(h.core.store.view(device)?.error?.code).toBe('run.user_stopped');
  });

  it('L17 §5.3: a stop inside another transaction ends the run only when that one commits', () => {
    const { runId } = h.send(conversationId, 'write');
    const stop = (fail: boolean) =>
      h.db.write((tx) => {
        h.core.commands.stop({ runId }, 'local-desktop', tx);
        if (fail) throw new Error('the caller failed');
      });
    expect(() => stop(true)).toThrow('the caller failed');
    expect(h.status(runId)).toBe('running');
    expect(h.driverCalls.filter((c) => c.kind === 'abort')).toEqual([]);
    stop(false);
    expect(h.status(runId)).toBe('cancelled');
    expect(h.driverCalls.filter((c) => c.kind === 'abort')).toHaveLength(1);
  });

  it('stop completes the streaming agent message as stopped and keeps its text', () => {
    const { runId } = h.send(conversationId, 'write');
    const messageId = h.core.writer.startAgentMessage(runId, agentId);
    h.core.writer.delta(messageId, 'text', 'partial answer');
    h.core.commands.stop({ runId }, 'local-desktop');
    const row = h.db.conn
      .prepare('select status, text from messages where id = ?')
      .get(messageId) as { status: string; text: string };
    expect(row).toEqual({ status: 'stopped', text: 'partial answer' });
  });

  it('stop does not clear the queue: the next run is dispatched', () => {
    const a = h.send(conversationId, 'a').runId;
    const b = h.send(conversationId, 'b').runId;
    h.core.commands.stop({ conversationId }, 'local-desktop');
    h.core.scheduler.pass();
    expect(h.status(a)).toBe('cancelled');
    expect(h.status(b)).toBe('running');
  });

  it('pause parks at the next step boundary; resume requeues', () => {
    const { runId } = h.send(conversationId, 'a');
    h.core.commands.pause(runId, 'local-desktop');
    expect(h.run(runId)).toMatchObject({ status: 'running', pause_requested: 1 });
    h.core.transitions.apply(runId, 'step_boundary', 'system');
    expect(h.run(runId)).toMatchObject({ status: 'paused', resume_to: 'queued' });
    const resumed = h.core.commands.resume(runId, 'local-desktop');
    expect(resumed.value.state).toBe('queued');
  });

  it('promote moves a queued run to second place behind a head that cannot be steered; removeQueued cancels it', () => {
    const head = h.send(conversationId, 'head').runId;
    const b = h.send(conversationId, 'b').runId;
    const c = h.send(conversationId, 'c').runId;
    h.core.commands.pause(head, 'local-desktop');
    h.core.transitions.apply(head, 'step_boundary', 'system');
    expect(h.status(head)).toBe('paused');
    h.core.commands.promote(c, 'local-desktop');
    const order = h.db.conn
      .prepare(
        'select id from runs where session_id = (select session_id from runs where id = ?) order by queue_ord',
      )
      .pluck()
      .all(head);
    expect(order).toEqual([head, c, b]);
    h.core.commands.removeQueued(b, 'local-desktop');
    expect(h.status(b)).toBe('cancelled');
    expect(() => h.core.commands.removeQueued(head, 'local-desktop')).toThrow(
      expect.objectContaining({ code: 'run.invalid_transition' }),
    );
  });

  it('L06 §5.3: a plan steer or promotion cannot join a wider run', () => {
    const head = h.send(conversationId, 'first').runId;
    const next = h.send(conversationId, '/plan only read', 'local-desktop', { delivery: 'steer' });
    expect(next.disposition).toBe('queued_no_steer');
    expect(next.runId).not.toBe(head);
    expect(h.core.commands.promote(next.runId, 'local-desktop').value).toMatchObject({
      id: next.runId,
      permissionMode: 'plan',
      state: 'queued',
    });
    expect(h.status(head)).toBe('running');
    expect(
      h.send(conversationId, '/planet', 'local-desktop', { delivery: 'steer' }).disposition,
    ).toBe('steered');
  });

  it('adv-m3 engine #14 / §5.3 rule 7: promote into a running head steers it; the queued run ends', () => {
    const head = h.send(conversationId, 'head').runId;
    const queued = h.send(conversationId, 'also do this');
    expect(h.status(head)).toBe('running');
    const promoted = h.core.commands.promote(queued.runId, 'local-desktop');
    expect(promoted.value.id).toBe(head);
    expect(h.status(queued.runId)).toBe('cancelled');
    const steer = h.db.conn
      .prepare("select payload from session_events where type = 'run.steered' and run_id = ?")
      .pluck()
      .get(head) as string;
    expect(JSON.parse(steer)).toEqual({ runId: head, messageId: queued.messageId });
  });

  it('adv-m3 engine #14 / row 16b: a device promote into a head above auto-edit only reorders', () => {
    const { conversationId: cnv } = h.addAgent('Bo', { permissionMode: 'full-access' });
    const head = h.send(cnv, 'head').runId;
    const b = h.send(cnv, 'b').runId;
    const c = h.send(cnv, 'c').runId;
    h.core.commands.promote(c, 'device:dev_1');
    expect(h.status(c)).toBe('queued');
    const order = h.db.conn
      .prepare('select id from runs where conversation_id = ? order by queue_ord')
      .pluck()
      .all(cnv);
    expect(order).toEqual([head, c, b]);
  });

  it('adv-m3 engine #14 / §5.3 rule 2: runs paused behind the head count toward the cap of 20', () => {
    h.send(conversationId, 'head');
    for (let i = 0; i < 20; i += 1) {
      const { runId } = h.send(conversationId, `q${i}`);
      h.core.commands.pause(runId, 'local-desktop');
    }
    expect(() => h.send(conversationId, 'one more')).toThrow(
      expect.objectContaining({ code: 'queue.full' }),
    );
  });

  it('L10 §4.1: RunControl includes all unfinished work and aborts drivers only after archive commits', () => {
    const paused = h.send(conversationId, 'pause').runId;
    h.core.commands.pause(paused, 'local-desktop');
    h.core.transitions.apply(paused, 'step_boundary', 'system');
    const queued = h.send(conversationId, 'next').runId;
    h.hold(agentId, 'agent-paused');
    const held = h.send(h.extraConversation(agentId), 'later').runId;
    const ids = [paused, queued, held];
    const before = ['paused', 'queued', 'held'];
    expect(ids.map(h.status)).toEqual(before);
    const { runControl } = h.core;
    const aborted = () => h.driverCalls.filter((c) => c.kind === 'abort').map((c) => c.runId);
    expect(runControl.activeRuns(agentId)).toBe(3);
    expect(() =>
      h.db.write((tx) => {
        runControl.cancelRuns(agentId, tx);
        expect(runControl.activeRuns(agentId)).toBe(0);
        expect(aborted()).toEqual([]);
        throw new Error('archive rolled back');
      }),
    ).toThrow('archive rolled back');
    expect(ids.map(h.status)).toEqual(before);
    expect(aborted()).toEqual([]);
    h.db.write((tx) => runControl.cancelRuns(agentId, tx));
    expect(ids.map(h.status)).toEqual(['cancelled', 'cancelled', 'cancelled']);
    expect(aborted().sort()).toEqual([...ids].sort());
  });

  it('RunControl counts active runs and cancels them', () => {
    h.send(conversationId, 'a');
    h.send(h.extraConversation(agentId), 'b');
    expect(h.core.runControl.activeRuns(agentId)).toBe(2);
    h.core.runControl.cancelRuns(agentId);
    expect(h.core.runControl.activeRuns(agentId)).toBe(0);
  });
});
