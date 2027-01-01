import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Id } from '@koda/contracts/ids';
import { migratedTestDb } from '../../db/testing';
import { delegated } from '../channels/start';
import { requireRun } from '../runs/rows';
import { closeMirrors } from './open';
import { mirrorRig, type MirrorRig } from './testing';

let rig: MirrorRig;
beforeEach(() => {
  rig = mirrorRig(migratedTestDb(), migratedTestDb());
});
afterEach(() => {
  rig.desktop.close();
  rig.host.close();
});

const OWNER = 'local-desktop';
const pull = (sessionId = rig.active().id) => rig.mirrors.apply(rig.page(sessionId));
const texts = () =>
  rig.service
    .messagesList({ conversationId: rig.conversationId, limit: 50 })
    .items.map((m) => (m.blocks[0]?.type === 'text' ? m.blocks[0].markdown : m.author.kind));
const rows = (table: string) =>
  rig.desktop.db.conn.prepare(`select count(*) from ${table}`).pluck().get();

function run(text = 'hello') {
  const sent = rig.say(text);
  rig.accept(sent.runId);
  pull();
  return sent;
}
function answered(text = 'hello', reply = 'Hi') {
  const sent = run(text);
  const { core } = rig.host;
  core.transitions.apply(sent.runId, 'dispatch', 'system');
  const id = core.writer.startAgentMessage(
    sent.runId,
    rig.host.run(sent.runId)['agent_id'] as string,
  );
  core.writer.delta(id, 'text', reply);
  core.writer.complete(id, 'complete');
  core.transitions.apply(sent.runId, 'final', 'system');
  pull();
  return { ...sent, replyId: id };
}

describe('L24b §5.24: commands on a mirror', () => {
  it('stop ends what the host never saw, and only asks for what it has', async () => {
    rig.fake.state.linked = false;
    const waiting = rig.say('never sent');
    await rig.service.stop({ runId: waiting.runId }, OWNER);
    expect(rig.desktop.status(waiting.runId)).toBe('cancelled');
    expect(texts()).toEqual([]);

    rig.fake.state.linked = true;
    const sent = run();
    await rig.service.stop({ runId: sent.runId }, OWNER);
    expect(rig.fake.calls.at(-1)).toEqual(['stop', sent.runId]);
    expect(rig.desktop.status(sent.runId)).toBe('queued');
    rig.host.core.commands.stop({ runId: sent.runId }, OWNER);
    pull();
    expect(rig.desktop.status(sent.runId)).toBe('cancelled');
  });

  it('pause, resume, promote, continue, steer and rewind need the link; stop and delete do not', async () => {
    const { runId, messageId } = answered();
    const next = run('second');
    rig.fake.state.linked = false;
    const offline = { code: 'host.offline' };
    await expect(rig.service.pause(next.runId, OWNER)).rejects.toMatchObject(offline);
    await expect(rig.service.resume(next.runId, OWNER)).rejects.toMatchObject(offline);
    await expect(rig.service.promote(next.runId, OWNER)).rejects.toMatchObject(offline);
    await expect(rig.service.continueQueue(rig.conversationId, OWNER)).rejects.toMatchObject(
      offline,
    );
    expect(rig.fake.calls.filter(([name]) => name !== 'moved')).toEqual([]);

    await rig.service.stop({ runId: next.runId }, OWNER);
    await rig.service.messagesDelete(messageId, OWNER);
    expect(rig.fake.calls.map(([name]) => name).filter((name) => name !== 'moved')).toEqual([
      'stop',
      'delete',
    ]);
    expect(rig.desktop.status(runId)).toBe('completed');
  });

  it('a deleted message is gone from the list at once, and from the rows with the log', async () => {
    const { messageId } = answered('a secret', 'Hi');
    expect(texts()).toEqual(['a secret', 'Hi']);
    rig.fake.state.linked = false;
    await rig.service.messagesDelete(messageId, OWNER);
    expect(texts()).toEqual(['user', 'Hi']);

    rig.fake.state.linked = true;
    await rig.there.messagesDelete(messageId, OWNER);
    pull();
    rig.fake.state.deleting = [];
    expect(texts()).toEqual(['user', 'Hi']);
    for (const { db } of [rig.desktop, rig.host])
      expect(
        db.conn
          .prepare("select count(*) from session_events where payload like '%a secret%'")
          .pluck()
          .get(),
      ).toBe(0);
  });

  it('a waiting message that is deleted ends its run', async () => {
    rig.fake.state.linked = false;
    const sent = rig.say('not this one');
    await rig.service.messagesDelete(sent.messageId, OWNER);
    expect(texts()).toEqual([]);
    expect(rig.desktop.status(sent.runId)).toBe('cancelled');
  });

  it('a rewind goes to the host first and goes on in the mirror of its next session', async () => {
    answered('first', 'one');
    const second = answered('second', 'two');
    const old = rig.active().id;
    const there = await rig.there.rewind(
      { conversationId: rig.conversationId, toMessageId: second.messageId, files: 'keep' },
      OWNER,
    );
    const hostSessionId = there.value.sessionId;
    rig.fake.state.rewound = { hostSessionId, restoredPaths: ['a.txt'], skippedPaths: [] };
    const done = await rig.service.rewind(
      { conversationId: rig.conversationId, toMessageId: second.messageId, files: 'keep' },
      OWNER,
    );
    expect(done.value).toMatchObject({ composerText: 'second', restoredPaths: ['a.txt'] });
    expect(rig.active()).toMatchObject({ mirror_of: hostSessionId, sync_state: 'behind' });
    expect(pull(old)).toMatchObject({ lastSeq: expect.any(Number) as number });
    rig.sessions.set(rig.active().id, hostSessionId as Id<'ses'>);
    pull();
    const { items } = rig.service.messagesList({ conversationId: rig.conversationId, limit: 50 });
    expect(items.map((message) => message.branch)).toEqual([
      'current',
      'current',
      'rewound',
      'rewound',
    ]);
  });

  it('clear opens a mirror without history and tells the host to close the old one', () => {
    answered();
    const old = rig.active().id;
    rig.service.clear(rig.conversationId, OWNER);
    expect(rig.active()).toMatchObject({ sync_state: 'behind', mirror_of: null });
    expect(rig.active().id).not.toBe(old);
    expect(rig.fake.calls.at(-1)).toEqual(['closed', old, { delete: false }]);
    expect(texts()).toEqual([]);
  });

  it('the model of the next run changes here alone', () => {
    answered();
    const before = rows('session_events');
    rig.service.switchModel(
      {
        id: rig.conversationId,
        modelId: `prv_01J0000000000000000000000A:model-b`,
        providerConnectionId: 'prv_01J0000000000000000000000A',
        effort: 'high',
      },
      OWNER,
    );
    expect(rows('session_events')).toBe(before);
    expect(rig.fake.calls.filter(([name]) => name !== 'moved')).toEqual([]);
    const next = rig.say('again');
    expect(rig.desktop.run(next.runId)).toMatchObject({
      model_id: `prv_01J0000000000000000000000A:model-b`,
      effort: 'high',
    });
  });

  it('a message steers a run that is at work, and waits as usual when the host has no such run', async () => {
    const { runId } = run();
    rig.host.core.transitions.apply(runId, 'dispatch', 'system');
    pull();
    const steer = { conversationId: rig.conversationId, text: 'faster', uploadIds: [] };
    const { value } = await rig.service.send({ ...steer, delivery: 'steer' }, OWNER);
    expect(value).toMatchObject({ runId, disposition: 'steered' });
    expect(rig.fake.calls.at(-1)).toMatchObject(['steer', runId, { messageId: value.messageId }]);

    rig.fake.state.steers = false;
    const later = await rig.service.send({ ...steer, delivery: 'steer' }, OWNER);
    expect(later.value.runId).not.toBe(runId);
    expect(rig.fake.rows.at(-1)).toMatchObject({ runId: later.value.runId });
  });

  it('retry asks the host again: a refused message by its run, an answer by its message', async () => {
    const sent = rig.say('try me');
    const row = rig.fake.rows[0];
    if (!row) throw new Error('nothing was sent');
    row.state = 'failed';
    row.code = 'host.bundle_too_large';
    rig.desktop.db.write((tx) =>
      rig.mirrors.move(tx, sent.runId, {
        to: 'failed',
        errorCode: 'host.bundle_too_large',
        at: rig.desktop.clock.now(),
        principal: 'system',
      }),
    );
    expect(
      rig.service.messagesList({ conversationId: rig.conversationId, limit: 5 }).items[0]?.pending,
    ).toMatchObject({ state: 'failed', code: 'host.bundle_too_large' });
    const { value } = await rig.service.retry({ runId: sent.runId }, OWNER);
    expect(value.rewound).toBe(false);
    expect(rig.fake.rows.at(-1)).toMatchObject({ runId: value.runId });
    expect(texts()).toEqual(['try me']);

    rig.accept(value.runId);
    pull();
    rig.host.core.transitions.apply(value.runId, 'dispatch', 'system');
    const id = rig.host.core.writer.startAgentMessage(
      value.runId,
      rig.host.run(value.runId)['agent_id'] as string,
    );
    rig.host.core.writer.complete(id, 'failed');
    rig.host.core.transitions.apply(value.runId, 'error', 'system', {
      errorCode: 'provider.overloaded',
    });
    pull();
    const again = await rig.service.retry({ messageId: id }, OWNER);
    expect(again.value.rewound).toBe(false);
    expect(rig.fake.rows.at(-1)?.input.blocks).toEqual([{ type: 'text', markdown: 'try me' }]);
  });

  it('L06 §5.7, R5760: a second Retry of an answer finds the first one, sent or not', async () => {
    const { runId, replyId } = answered();
    const sent = rig.fake.rows.length;
    const first = await rig.service.retry({ messageId: replyId }, OWNER);
    expect(rig.fake.rows).toHaveLength(sent + 1);
    expect((await rig.service.retry({ messageId: replyId }, OWNER)).value).toEqual(first.value);
    rig.accept(first.value.runId);
    pull();
    expect((await rig.service.retry({ runId }, OWNER)).value).toEqual(first.value);
    expect(rig.fake.rows).toHaveLength(sent + 1);
  });

  it('a result of another run is not written into a session on a host', () => {
    const { runId } = rig.desktop.send(rig.desktop.addAgent('Bea').conversationId, 'go');
    const posted = rig.desktop.db.write((tx) =>
      rig.desktop.core.deliveries.post(tx, {
        agentId: rig.agentId,
        conversationId: rig.conversationId,
        runId,
        taint: 'clean',
        content: { blocks: [{ type: 'text', markdown: 'done' }] },
      }),
    );
    expect(posted).toEqual({ status: 'refused', code: 'host.unsupported_operation' });
  });

  it('a conversation that goes takes its sessions on the host with it', () => {
    answered();
    const { id } = rig.active();
    rig.desktop.db.write((tx) => closeMirrors(rig.desktop.ctx, tx, rig.conversationId));
    expect(rig.fake.calls.at(-1)).toEqual(['closed', id, { delete: true }]);
  });

  it('L06 AC 45: a worker that a mirrored run started has it as its parent and stops with it', async () => {
    const { runId } = run();
    rig.host.core.transitions.apply(runId, 'dispatch', 'system');
    pull();
    const other = rig.desktop.addAgent('Bea');
    const started = rig.desktop.db.write((tx) =>
      rig.desktop.core.work.start(tx, {
        ...delegated(requireRun(tx, runId), null),
        agentId: other.agentId,
        conversationId: other.conversationId,
        session: 'active',
        taint: [],
        message: { author: { kind: 'system' }, blocks: [{ type: 'text', markdown: 'Look' }] },
        idempotencyKey: 'home:1',
      }),
    );
    if (started.status !== 'queued') throw new Error(started.status);
    const child = started.runId;
    expect(rig.desktop.run(child)).toMatchObject({ parent_run_id: runId, root_run_id: runId });
    await rig.service.stop({ runId }, OWNER);
    expect(rig.desktop.status(child)).toBe('cancelled');
    expect(rig.desktop.status(runId)).toBe('running');
  });
});
