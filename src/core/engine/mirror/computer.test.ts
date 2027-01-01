import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMirroredSessions, type MirroredSessions } from '../../computer';
import { migratedTestDb } from '../../db/testing';
import { HOST, mirrorRig, type MirrorRig } from './testing';

/** The browser and the screen of a host in the log of its runs (L23 §5.11). */

const ID = 'cus_01JM0CK0000000000000000001';
const MINE = 'cus_01JM0CK0000000000000000002';
const at = '2026-09-01T10:00:00.000Z';
const takeover = {
  reasonKey: 'computer.takeover.sign_in',
  reason: 'The shop asks who you are',
  requestedAt: at,
  expiresAt: '2026-09-01T10:30:00.000Z',
};

let rig: MirrorRig;
let there: MirroredSessions;
const publish = vi.fn();
const show = vi.fn();
const addRef = vi.fn();
beforeEach(() => {
  rig = mirrorRig(migratedTestDb(), migratedTestDb());
  for (const mock of [publish, show, addRef]) mock.mockClear();
  const { db, ctx } = rig.desktop;
  there = createMirroredSessions({
    ...{ db, feed: ctx.feed, blobs: { addRef }, publish, show },
    takeOverMinutes: () => 30,
  });
  ctx.mirrorComputer = there;
});
afterEach(() => {
  rig.desktop.close();
  rig.host.close();
});

const pull = () => rig.mirrors.apply(rig.page(rig.active().id));
const news = () => publish.mock.calls.map(([, , name, , payload]) => [name, payload]);

/** A run on the host with an open reply, and what its Core writes about the session. */
function working() {
  const { runId } = rig.say('Buy it');
  const sessionId = rig.accept(runId);
  const { core, db } = rig.host;
  core.transitions.apply(runId, 'dispatch', 'system');
  const agentId = String(rig.host.run(runId)['agent_id']);
  const messageId = core.writer.startAgentMessage(runId, agentId);
  const log = (type: string, payload: object) =>
    db.write((tx) =>
      core.log.append(tx, sessionId, {
        ...{ type, principal: 'system', runId },
        payload: { computerSessionId: ID, ...payload },
      } as never),
    );
  const card = (state: string, more: object = {}, id = ID) =>
    log('message.block_updated', {
      ...{ messageId, index: 0, by: 'computer.session', computerSessionId: undefined },
      block: {
        ...{ type: 'computer', computerSessionId: id, kind: 'browser', state, agentId, ...more },
      },
    });
  return {
    runId,
    agentId,
    messageId,
    log,
    card,
    end: () => core.writer.complete(messageId, 'complete'),
  };
}
const started = { kind: 'browser', driver: 'playwright' };

describe('a computer session of a host', () => {
  it('L23 §5.11: the rows here follow the log of the host', () => {
    const w = working();
    w.log('computer.started', started);
    pull();
    expect(there.find(ID)).toMatchObject({
      ...{ kind: 'browser', state: 'active', host_id: HOST, run_id: w.runId, profile_id: null },
      agent_id: rig.agentId,
    });
    w.log('computer.takeover_requested', { reasonKey: takeover.reasonKey });
    pull();
    const waits = JSON.parse(there.find(ID)?.takeover ?? '') as typeof takeover;
    expect(Date.parse(waits.expiresAt) - Date.parse(waits.requestedAt)).toBe(30 * 60_000);
    // The card has the words of the agent and the end as the host counts it.
    w.card('taken_over', { takeover });
    pull();
    expect(there.views()).toMatchObject([{ id: ID, hostId: HOST, state: 'taken_over', takeover }]);

    const changed = vi.fn();
    there.watch(ID).add(changed);
    w.log('computer.takeover_ended', { by: 'local-desktop' });
    w.card('awaiting_approval');
    pull();
    expect(there.find(ID)).toMatchObject({ state: 'awaiting_approval', takeover: null });
    expect(changed).toHaveBeenCalled();
    w.log('computer.paused', { cause: 'user_input' });
    pull();
    expect(there.find(ID)).toMatchObject({ state: 'paused', pause_cause: 'user_input' });
    w.log('computer.resumed', { cause: 'user_input' });
    w.log('computer.ended', { reason: 'completed' });
    // What is over stays over.
    w.card('active');
    w.log('computer.started', started);
    pull();
    expect(there.find(ID)).toMatchObject({ state: 'ended', end_reason: 'completed' });
    expect(there.views()).toEqual([]);
    const session = { computerSessionId: ID, runId: w.runId };
    const kind = 'browser';
    expect(news()).toEqual([
      ['computer.session_started', { ...session, kind, agentId: rig.agentId }],
      ['computer.takeover_requested', { ...session, reasonKey: takeover.reasonKey }],
      ['computer.takeover_ended', session],
      ['computer.session_ended', { ...session, kind, reason: 'completed' }],
    ]);
  });

  it('L24b §5.16: a picture of an action is found at its host, and kept once it is here', () => {
    const w = working();
    const blobId = `blb_${'a'.repeat(64)}`;
    w.log('computer.started', started);
    w.log('computer.action', {
      ...{ n: 1, class: 'pointer', action: 'click', params: {}, result: 'ok', durationMs: 5 },
      afterFrame: blobId,
    });
    pull();
    expect(there.find(ID)?.action_count).toBe(1);
    expect(there.hostsOf(blobId)).toEqual([HOST]);
    expect(there.hostsOf(`blb_${'b'.repeat(64)}`)).toEqual([]);
    // Another host that sends the same bytes has nothing to do with it.
    rig.desktop.db.write((tx) => there.arrived(tx, 'hst_other', blobId));
    expect(addRef).not.toHaveBeenCalled();
    rig.desktop.db.write((tx) => there.arrived(tx, HOST, blobId));
    expect(addRef.mock.calls[0]?.slice(1)).toEqual([blobId, { kind: 'computer_frame', id: ID }]);
  });

  it('L24b §5.27: a host cannot name a session of this desktop', () => {
    const { runId, card, log } = working();
    // A session of this computer, of a run of its own.
    const own = rig.desktop.extraConversation(rig.agentId);
    const here = rig.desktop.db;
    here.write((tx) =>
      tx.conn.prepare('update conversations set host_id = null where id = ?').run(own),
    );
    const mine = rig.desktop.send(own, 'Look', 'local-desktop').runId;
    here.write((tx) =>
      tx.conn
        .prepare(
          `insert into computer_sessions (id, kind, run_id, session_id, agent_id, driver, state,
             started_at) select ?, 'browser', id, session_id, agent_id, 'playwright', 'active', 0
             from runs where id = ?`,
        )
        .run(MINE, mine),
    );
    expect(there.find(MINE)).toBeUndefined();
    card('active', {}, MINE);
    expect(pull()).toMatchObject({ refused: 'foreign_id' });
    log('computer.ended', { computerSessionId: MINE, reason: 'failed' });
    expect(pull()).toMatchObject({ refused: 'foreign_id' });
    expect(here.conn.prepare('select state from computer_sessions').pluck().all()).toEqual([
      'active',
    ]);
    expect(rig.desktop.status(runId)).toBe('queued');
  });

  it('L24b §4.5: the end of the run ends it, and a copy that was cut shows that itself', () => {
    const w = working();
    w.log('computer.started', started);
    w.card('active');
    pull();
    const { id } = rig.active();
    rig.desktop.db.write((tx) => rig.mirrors.detach(tx, id, 'host.not_found'));
    expect(there.find(ID)).toMatchObject({ state: 'ended', end_reason: 'run_ended' });
    expect(show.mock.calls[0]?.[1]).toMatchObject({ id: ID, state: 'ended' });
  });

  it('L23 §5.11: a run that ends leaves the card to its host', () => {
    const w = working();
    w.log('computer.started', started);
    w.end();
    rig.host.core.transitions.apply(w.runId, 'final', 'system');
    pull();
    expect(there.find(ID)?.state).toBe('ended');
    expect(show).not.toHaveBeenCalled();
  });
});
