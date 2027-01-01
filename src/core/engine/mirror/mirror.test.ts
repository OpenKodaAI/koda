import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { mirrorRig, type MirrorRig } from './testing';

let rig: MirrorRig;
beforeEach(() => {
  rig = mirrorRig(migratedTestDb(), migratedTestDb());
});
afterEach(() => {
  rig.desktop.close();
  rig.host.close();
});

const events = (sessionId: string) =>
  rig.desktop.db.conn
    .prepare('select count(*) from session_events where session_id = ?')
    .pluck()
    .get(sessionId);
const list = () =>
  rig.service
    .messagesList({ conversationId: rig.conversationId, limit: 50 })
    .items.map((message) => [
      message.id,
      message.author.kind,
      message.blocks.map((block) => (block.type === 'text' ? block.markdown : block.type)).join(),
      message.pending?.state,
    ]);
/** The host answers the run it has taken. */
function answer(runId: string, text: string) {
  const { core } = rig.host;
  core.transitions.apply(runId, 'dispatch', 'system');
  const id = core.writer.startAgentMessage(runId, rig.host.run(runId)['agent_id'] as string);
  core.writer.delta(id, 'text', text);
  core.writer.complete(id, 'complete');
  core.transitions.apply(runId, 'final', 'system');
  return id;
}
const pull = (sessionId = rig.active().id) => rig.mirrors.apply(rig.page(sessionId));

describe('L06 AC 45: a session on a host', () => {
  it('L06 AC 45: sending writes the run and hands it over in one transaction, and no event', () => {
    const sent = rig.say('hello there');
    const session = rig.active();
    expect(session).toMatchObject({ sync_state: 'behind', last_seq: 0 });
    expect(rig.desktop.status(sent.runId)).toBe('queued');
    expect(rig.fake.rows).toHaveLength(1);
    expect(rig.fake.rows[0]).toMatchObject({ runId: sent.runId, sessionId: session.id });
    expect(events(session.id)).toBe(0);

    rig.fake.state.refuseSend = true;
    const runs = () => rig.desktop.db.conn.prepare('select count(*) from runs').pluck().get();
    expect(() => rig.say('again')).toThrow();
    expect(runs()).toBe(1);
    expect(events(session.id)).toBe(0);
  });

  it('L06 AC 45: a waiting message is listed once as pending, and once as itself afterwards', () => {
    const sent = rig.say('hello there');
    const id = sent.messageId;
    expect(list()).toEqual([[id, 'user', 'hello there', 'sending']]);

    rig.accept(sent.runId);
    expect(pull()).toEqual({ lastSeq: rig.active().last_seq });
    expect(list()).toEqual([[id, 'user', 'hello there', undefined]]);
    const reply = answer(sent.runId, 'Hi');
    pull();
    expect(list()).toEqual([
      [id, 'user', 'hello there', undefined],
      [reply, 'agent', 'Hi', undefined],
    ]);
  });

  it('L06 AC 45: an unsupported command is refused and writes nothing here', async () => {
    rig.fake.state.unsupported.add('send');
    const count = (table: string) =>
      rig.desktop.db.conn.prepare(`select count(*) from ${table}`).pluck().get();
    const before = ['runs', 'sessions', 'messages', 'session_events'].map(count);
    expect(() => rig.say('hello')).toThrow(
      expect.objectContaining({ code: 'host.unsupported_operation' }),
    );
    expect(['runs', 'sessions', 'messages', 'session_events'].map(count)).toEqual(before);

    rig.fake.state.unsupported.clear();
    rig.fake.state.unsupported.add('pause');
    const { runId } = rig.say('hello');
    await expect(rig.service.pause(runId, 'local-desktop')).rejects.toMatchObject({
      code: 'host.unsupported_operation',
    });
    expect(rig.fake.calls).toEqual([]);
  });

  it('L06 AC 45: only a mirrored event moves the run, and no scheduler of this Core starts it', () => {
    const sent = rig.say('hello');
    rig.desktop.core.scheduler.pass();
    expect(rig.desktop.driverCalls).toEqual([]);
    expect(rig.desktop.status(sent.runId)).toBe('queued');

    rig.accept(sent.runId);
    rig.host.core.transitions.apply(sent.runId, 'dispatch', 'system');
    expect(rig.desktop.status(sent.runId)).toBe('queued');
    pull();
    expect(rig.desktop.status(sent.runId)).toBe('running');
    rig.desktop.core.scheduler.pass();
    expect(rig.desktop.driverCalls).toEqual([]);

    rig.host.core.transitions.apply(sent.runId, 'final', 'system');
    pull();
    expect(rig.desktop.run(sent.runId)).toMatchObject({ status: 'completed' });
    expect(rig.desktop.run(sent.runId)['ended_at']).not.toBeNull();
  });
});

describe('L24b §4.5: pages of the host', () => {
  function started() {
    const sent = rig.say('hello');
    rig.accept(sent.runId);
    pull();
    return sent;
  }

  it('the mirror is the log of the host, event by event', () => {
    const { runId } = started();
    answer(runId, 'Hi there');
    pull();
    const mirror = rig.active().id;
    const there = rig.sessions.get(mirror) as string;
    const rows = (db: typeof rig.desktop.db, id: string) =>
      db.conn
        .prepare(
          'select seq, type, v, run_id, message_id, principal, payload from session_events where session_id = ? order by seq',
        )
        .all(id)
        .map((row) => {
          const { payload, ...rest } = row as { payload: string };
          return { ...rest, payload: JSON.parse(payload) as unknown };
        });
    const here = rows(rig.desktop.db, mirror).filter((row) => row !== undefined);
    const theirs = rows(rig.host.db, there);
    expect(here.slice(1)).toEqual(theirs.slice(1));
    expect(here).toHaveLength(theirs.length);
    expect(rig.active().last_seq).toBe(theirs.length);
  });

  it('a page that names a number twice, or one already here, is refused', () => {
    const { runId } = started();
    const before = rig.active().last_seq;
    const old = rig.page(rig.active().id, 0);
    expect(rig.mirrors.apply(old)).toMatchObject({ refused: 'invalid_page' });
    answer(runId, 'Hi');
    const page = rig.page(rig.active().id);
    const twice = { ...page, events: [...page.events.slice(0, 1), ...page.events] };
    expect(rig.mirrors.apply(twice)).toMatchObject({ refused: 'invalid_page' });
    expect(events(rig.active().id)).toBe(before);
  });

  it('a hole that the page does not name refuses it whole', () => {
    const { runId } = started();
    answer(runId, 'Hi');
    const page = rig.page(rig.active().id);
    const before = rig.active().last_seq;
    const [first, , ...rest] = page.events;
    const holed = { ...page, events: [...(first ? [first] : []), ...rest] };
    expect(rig.mirrors.apply(holed)).toMatchObject({ refused: 'invalid_page' });
    expect(rig.active().last_seq).toBe(before);
    expect(rig.desktop.status(runId)).toBe('queued');
  });

  it('an event that names a run or a message of this Core is refused, and theirs stay', () => {
    const other = rig.desktop.extraConversation(rig.agentId);
    const local = rig.desktop.send(other, 'private');
    const { runId } = started();
    rig.host.core.transitions.apply(runId, 'dispatch', 'system');
    const page = rig.page(rig.active().id);
    const was = rig.desktop.run(local.runId);
    const swap = JSON.parse(JSON.stringify(page).replaceAll(runId, local.runId)) as typeof page;
    expect(rig.mirrors.apply(swap)).toMatchObject({ refused: 'foreign_id' });
    expect(rig.desktop.run(local.runId)).toEqual(was);

    const id = answer(runId, 'Hi');
    const stolen = JSON.parse(
      JSON.stringify(rig.page(rig.active().id)).replaceAll(id, local.messageId),
    ) as typeof page;
    expect(rig.mirrors.apply(stolen)).toMatchObject({ refused: 'foreign_id' });
    expect(
      rig.desktop.db.conn
        .prepare('select conversation_id from messages where id = ?')
        .pluck()
        .get(local.messageId),
    ).toBe(other);
  });

  it('a mirror cut from its host keeps its rows and ends its runs', () => {
    const { runId } = started();
    rig.host.core.transitions.apply(runId, 'dispatch', 'system');
    rig.host.core.writer.startAgentMessage(runId, rig.host.run(runId)['agent_id'] as string);
    pull();
    const { id } = rig.active();
    rig.desktop.db.write((tx) => rig.mirrors.detach(tx, id, 'host.mirror_invalid'));
    expect(rig.active().sync_state).toBe('detached');
    expect(rig.desktop.run(runId)).toMatchObject({
      status: 'cancelled',
      error_code: 'host.mirror_invalid',
    });
    expect(() => rig.say('more')).toThrow(
      expect.objectContaining({ code: 'run.invalid_transition' }),
    );
    const again = rig.desktop.db.write((tx) => rig.mirrors.reopen(tx, rig.conversationId));
    expect(again).toMatch(/^ses_/);
    const next = rig.say('more');
    expect(rig.fake.rows.at(-1)).toMatchObject({ runId: next.runId, sessionId: again });
    expect(list().map((row) => row[2])).toContain('hello');
  });
});
