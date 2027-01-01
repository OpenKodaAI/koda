import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fullDisk, migratedTestDb } from '../../db/testing';
import { PRV_A, PRV_B, engineHarness, type EngineHarness } from '../runs/testing';
import { PASS_INTERVAL_MS, orderHeads } from './scheduler';

let h: EngineHarness;
beforeEach(() => {
  h = engineHarness(migratedTestDb());
});
afterEach(() => {
  h.core.scheduler.stop();
  h.close();
});

const finish = (runId: string) => h.core.transitions.apply(runId, 'final', 'system');

describe('queue and scheduler (L06 §5.3, §5.4)', () => {
  it('L06 AC 1: sending while a run is running queues; runs of one session start in queue_ord order', () => {
    const { conversationId } = h.addAgent('Ada');
    const first = h.send(conversationId, 'one');
    expect(first.disposition).toBe('started');
    const second = h.send(conversationId, 'two');
    const third = h.send(conversationId, 'three');
    expect(second.disposition).toBe('queued');
    expect(third.disposition).toBe('queued');
    expect(h.status(second.runId)).toBe('queued');
    finish(first.runId);
    h.core.scheduler.pass();
    expect(h.status(second.runId)).toBe('running');
    expect(h.status(third.runId)).toBe('queued');
    finish(second.runId);
    h.core.scheduler.pass();
    expect(h.status(third.runId)).toBe('running');
    const starts = h.driverCalls.filter((c) => c.kind === 'start').map((c) => c.runId);
    expect(starts).toEqual([first.runId, second.runId, third.runId]);
  });

  it('L06 AC 2: a third run of an agent with taskLimit 2 is held(agent-busy) and starts within one pass', () => {
    const { agentId, conversationId } = h.addAgent('Ada');
    const a = h.send(conversationId, 'a');
    const b = h.send(h.extraConversation(agentId), 'b');
    const c = h.send(h.extraConversation(agentId), 'c');
    expect([a, b].map((r) => h.status(r.runId))).toEqual(['running', 'running']);
    expect(c.disposition).toBe('queued');
    expect(h.run(c.runId)).toMatchObject({ status: 'held', hold_reason: 'agent-busy' });
    finish(a.runId);
    expect(h.core.scheduler.pass()).toEqual([c.runId]);
    expect(h.status(c.runId)).toBe('running');
  });

  it('L06 AC 3: global and provider limits each hold with task-limit independently', () => {
    const ada = h.addAgent('Ada', { taskLimit: 8 });
    h.setGlobalLimit(1);
    const a = h.send(ada.conversationId, 'a');
    const b = h.send(h.extraConversation(ada.agentId), 'b');
    expect(h.status(a.runId)).toBe('running');
    expect(h.run(b.runId)).toMatchObject({ status: 'held', hold_reason: 'task-limit' });
    finish(a.runId);
    h.core.scheduler.pass();
    expect(h.status(b.runId)).toBe('running');
    finish(b.runId);

    h.setGlobalLimit(32);
    h.setConnectionLimit(PRV_A, 1);
    const c = h.send(ada.conversationId, 'c');
    const d = h.send(h.extraConversation(ada.agentId), 'd');
    expect(h.status(c.runId)).toBe('running');
    expect(h.run(d.runId)).toMatchObject({ status: 'held', hold_reason: 'task-limit' });
    // A run on another connection is not limited by the first one's slot.
    const bob = h.addAgent('Bob', { providerConnectionId: PRV_B });
    expect(h.status(h.send(bob.conversationId, 'e').runId)).toBe('running');
  });

  it('L06 AC 4: a waiting run holds no slot; answering it with no free slot yields held', () => {
    const { agentId, conversationId } = h.addAgent('Ada', { taskLimit: 1 });
    const a = h.send(conversationId, 'a');
    h.core.transitions.apply(a.runId, 'approval_requested', 'system');
    const b = h.send(h.extraConversation(agentId), 'b');
    expect(h.status(b.runId)).toBe('running');
    h.core.transitions.apply(a.runId, 'answered', 'local-desktop');
    expect(h.run(a.runId)).toMatchObject({ status: 'held', hold_reason: 'agent-busy' });
    finish(b.runId);
    h.core.scheduler.pass();
    expect(h.status(a.runId)).toBe('running');
  });

  it('L06 AC 10: after an attended failure the queue waits for queue.continue or a new send', () => {
    const { conversationId } = h.addAgent('Ada');
    const a = h.send(conversationId, 'a');
    const b = h.send(conversationId, 'b');
    h.core.transitions.apply(a.runId, 'error', 'system', { errorCode: 'model.unavailable' });
    h.core.scheduler.pass();
    expect(h.status(b.runId)).toBe('queued');
    expect(h.conversations.get(conversationId)?.queueState).toBe('paused_after_failure');
    h.core.commands.continueQueue(conversationId, 'local-desktop');
    h.core.scheduler.pass();
    expect(h.status(b.runId)).toBe('running');

    h.core.transitions.apply(b.runId, 'error', 'system', { errorCode: 'model.unavailable' });
    expect(h.conversations.get(conversationId)?.queueState).toBe('paused_after_failure');
    const c = h.send(conversationId, 'c');
    expect(c.disposition).toBe('started');
    expect(h.conversations.get(conversationId)?.queueState).toBe('open');
  });

  it('L06 AC 10: an unattended failure leaves the queue open', () => {
    const { conversationId } = h.addAgent('Ada');
    const a = h.send(conversationId, 'a');
    h.db.write((tx) => tx.conn.prepare('update runs set unattended = 1 where id = ?').run(a.runId));
    const b = h.send(conversationId, 'b');
    h.core.transitions.apply(a.runId, 'error', 'system', { errorCode: 'model.unavailable' });
    h.core.scheduler.pass();
    expect(h.conversations.get(conversationId)?.queueState).toBe('open');
    expect(h.status(b.runId)).toBe('running');
  });

  it('dispatches nothing while the kill switch is engaged and sends fail guardrail.killed', () => {
    const { conversationId } = h.addAgent('Ada');
    h.engage(true);
    expect(() => h.send(conversationId, 'x')).toThrow(
      expect.objectContaining({ code: 'guardrail.killed' }),
    );
    expect(h.core.scheduler.pass()).toEqual([]);
  });

  it('orders attended before unattended unless the unattended run waited over 10 min', () => {
    const row = (id: string, unattended: number, queued_at: number) =>
      ({ id, unattended, queued_at }) as never;
    const now = 20 * 60_000;
    expect(
      orderHeads([row('u', 1, now - 1000), row('a', 0, now - 10)], now).map(
        (r: { id: string }) => r.id,
      ),
    ).toEqual(['a', 'u']);
    expect(
      orderHeads([row('a', 0, now - 10), row('u', 1, 0)], now).map((r: { id: string }) => r.id),
    ).toEqual(['u', 'a']);
  });

  it('passes every 5 s once started', () => {
    const { agentId, conversationId } = h.addAgent('Ada', { taskLimit: 1 });
    const a = h.send(conversationId, 'a');
    const b = h.send(h.extraConversation(agentId), 'b');
    expect(h.status(b.runId)).toBe('held');
    h.core.scheduler.start();
    h.db.write((tx) =>
      tx.conn
        .prepare("update runs set status = 'completed', ended_at = 1 where id = ?")
        .run(a.runId),
    );
    h.clock.advance(PASS_INTERVAL_MS);
    expect(h.status(b.runId)).toBe('running');
  });

  it('R5769: a pass that cannot write is not the last one', () => {
    const { agentId, conversationId } = h.addAgent('Ada', { taskLimit: 1 });
    const a = h.send(conversationId, 'a');
    const b = h.send(h.extraConversation(agentId), 'b');
    h.core.scheduler.start();
    // What the sends asked for, so only the pass of every 5 s is left.
    h.clock.advance(1);
    h.db.conn
      .prepare("update runs set status = 'completed', ended_at = 1 where id = ?")
      .run(a.runId);
    const room = fullDisk(h.db);
    // The real clock takes what a timer throws to the log (R5767).
    expect(() => h.clock.advance(PASS_INTERVAL_MS)).toThrow(
      expect.objectContaining({ code: 'storage.disk_full' }),
    );
    room();
    h.clock.advance(PASS_INTERVAL_MS);
    expect(h.status(b.runId)).toBe('running');
  });

  it('a started scheduler outliving its closed database neither throws nor reschedules', () => {
    h.core.scheduler.start();
    h.db.conn.close();
    expect(() => h.clock.advance(PASS_INTERVAL_MS * 3)).not.toThrow();
    expect(h.core.scheduler.pass()).toEqual([]);
  });
});

describe('sessions.send addressing (L06 §5.3)', () => {
  it('L06 AC 57: archived lead with no mention fails agent.archived; a mention starts that member', () => {
    const lead = h.addAgent('Lead', { state: 'archived' });
    const mia = h.addAgent('Mia');
    const channel = h.channel(lead.agentId);
    expect(() => h.send(channel, 'hello all')).toThrow(
      expect.objectContaining({ code: 'agent.archived' }),
    );
    expect(
      h.db.conn.prepare('select count(*) from runs where conversation_id = ?').pluck().get(channel),
    ).toBe(0);
    const sent = h.send(channel, 'hey @Mia can you look');
    expect(h.run(sent.runId)).toMatchObject({
      agent_id: mia.agentId,
      status: 'running',
      trigger: 'channel',
    });
  });

  it('refuses empty messages, unknown uploads and a full queue', () => {
    const { conversationId } = h.addAgent('Ada');
    expect(() => h.send(conversationId, '   ')).toThrow(
      expect.objectContaining({ code: 'message.empty' }),
    );
    expect(() =>
      h.send(conversationId, 'x', 'local-desktop', {
        uploadIds: ['upl_01J0000000000000000000000'],
      }),
    ).toThrow(expect.objectContaining({ code: 'upload.not_found' }));
    h.send(conversationId, 'head');
    for (let i = 0; i < 20; i += 1) h.send(conversationId, `q${i}`);
    expect(() => h.send(conversationId, 'one more')).toThrow(
      expect.objectContaining({ code: 'queue.full' }),
    );
  });

  it('steers a running head and queues a device steer above auto-edit as its own run', () => {
    const { conversationId } = h.addAgent('Ada', { permissionMode: 'full-access' });
    const head = h.send(conversationId, 'work');
    const steer = h.send(conversationId, 'also this', 'local-desktop', { delivery: 'steer' });
    expect(steer).toMatchObject({ disposition: 'steered', runId: head.runId });
    const device = h.send(conversationId, 'from phone', 'device:dev_1', { delivery: 'steer' });
    expect(device.disposition).toBe('queued_no_steer');
    expect(h.run(device.runId)).toMatchObject({ status: 'queued', permission_mode: 'auto-edit' });
  });

  it('a poke after stop() arms no timer (the Core is closing)', () => {
    h.core.scheduler.stop();
    const before = h.clock.pendingTimers();
    h.core.scheduler.poke();
    expect(h.clock.pendingTimers()).toBe(before);
    h.core.scheduler.start();
    h.core.scheduler.poke();
    expect(h.clock.pendingTimers()).toBeGreaterThan(before);
  });

  it('adv-m3 r2 N5 / row 29: a held(budget) run is re-evaluated on every pass; cleared, it returns to the queue, then runs', () => {
    const { agentId, conversationId } = h.addAgent('Ada');
    const run = h.send(conversationId, 'spend').runId;
    h.core.transitions.apply(run, 'budget_hold', 'system');
    expect(h.run(run)).toMatchObject({ status: 'held', hold_reason: 'budget' });
    // The probe still holds it (spend over a limit, or the same day): the pass moves nothing.
    h.hold(agentId, 'budget');
    h.core.scheduler.pass();
    expect(h.run(run)).toMatchObject({ status: 'held', hold_reason: 'budget' });
    // The period rolled over: row 29 (`queued` in place), then the next pass dispatches it.
    h.hold(agentId, null);
    h.core.scheduler.pass();
    expect(h.status(run)).toBe('running');
    const states = h.db.conn
      .prepare(
        `select json_extract(payload, '$.to') from session_events
          where run_id = ? and type = 'run.state_changed' order by seq`,
      )
      .pluck()
      .all(run);
    expect(states).toEqual(['running', 'held', 'queued', 'running']);
  });

  it('row 29 restores a non-head budget hold to queued in place without starting it', () => {
    const { agentId, conversationId } = h.addAgent('Ada');
    const first = h.send(conversationId, 'first').runId;
    const second = h.send(conversationId, 'second').runId;
    h.core.transitions.apply(second, 'budget_hold', 'system');
    const order = h.run(second).queue_ord;
    h.hold(agentId, 'budget');
    h.core.scheduler.pass();
    expect(h.run(second)).toMatchObject({ status: 'held', hold_reason: 'budget' });
    h.hold(agentId, null);
    expect(h.core.scheduler.pass()).toEqual([]);
    expect(h.run(second)).toMatchObject({ status: 'queued', queue_ord: order });
    expect(h.status(first)).toBe('running');
    finish(first);
    expect(h.core.scheduler.pass()).toEqual([second]);
  });
});
