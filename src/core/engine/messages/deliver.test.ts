import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import { migratedTestDb } from '../../db/testing';
import { KodaError } from '../../kernel';
import type { JoinConversation, RunDelivery } from '../queue/ports';
import { engineHarness, type EngineHarness } from '../runs/testing';
import { appendMessage, nextOrd } from './append';
import { createDeliveries } from './deliver';

let h: EngineHarness;
let join: ReturnType<typeof vi.fn<JoinConversation>>;
beforeEach(() => {
  h = engineHarness(migratedTestDb());
  h.ctx.taint.raise = vi.fn();
  join = vi.fn<JoinConversation>(() => true);
});
afterEach(() => h.close());

const text = (markdown: string): MessageBlockEntity => ({ type: 'text', markdown });
const decision: MessageBlockEntity = {
  type: 'decision',
  id: 'apr_1',
  title: 'Send it?',
  options: [],
};

/** A finished message of a live run in its own conversation, and where its words go. */
function setup(blocks: MessageBlockEntity[], status = 'complete') {
  const from = h.addAgent('Ada');
  const to = h.addAgent('Bob');
  const { runId } = h.send(from.conversationId, 'go');
  if (!runId) throw new Error('no run');
  const messageId = h.ids.next('msg');
  h.db.write((tx) => {
    const session = String(h.run(runId)['session_id']);
    const ord = nextOrd(tx, from.conversationId);
    const author = { kind: 'agent' as const, agentId: from.agentId };
    appendMessage(h.ctx.log, tx, session, { messageId, ord, author, blocks, runId }, 'system');
    h.ctx.log.append(tx, session, {
      type: 'message.completed',
      principal: 'system',
      messageId,
      payload: { messageId, status },
    });
  });
  const input: RunDelivery = {
    conversationId: to.conversationId,
    agentId: from.agentId,
    runId,
    taint: 'clean',
    content: { fromMessageId: messageId },
  };
  const post = (patch: Partial<RunDelivery> = {}) =>
    h.db.write((tx) => createDeliveries(h.ctx, join).post(tx, { ...input, ...patch }));
  return { from, to, runId, post };
}

const messages = (id: string) =>
  h.db.conn
    .prepare(
      'select author_kind, status, blocks, run_id, text from messages where conversation_id=? order by ord',
    )
    .all(id) as { author_kind: string; status: string; blocks: string; text: string }[];
const count = (table: string) => h.db.conn.prepare(`select count(*) from ${table}`).pluck().get();
const written = () => ['sessions', 'messages', 'session_events', 'runs'].map(count);

it('L06 §5.10: writes text and artifacts, leaves what only the run can answer, starts no run', () => {
  const artifact = {
    type: 'artifact',
    artifactId: h.ids.next('art'),
    agentId: h.ids.next('agt'),
  } as const;
  const form: MessageBlockEntity = {
    type: 'form',
    id: 'frm_1',
    title: 'Key',
    fields: [],
    submitLabel: 'Save',
  };
  const blocks = [text('Report'), decision, form, artifact];
  const { to, post } = setup(blocks);
  const runs = count('runs');
  post();
  post({ content: { blocks } });
  const rows = messages(to.conversationId);
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row).toMatchObject({ author_kind: 'agent', status: 'complete', run_id: null });
    expect(JSON.parse(row.blocks)).toEqual([text('Report'), artifact]);
  }
  expect(count('runs')).toBe(runs);
  expect(h.ctx.taint.raise).not.toHaveBeenCalled();
  expect(
    h.db.conn
      .prepare('select unread_count, preview from conversations where id=?')
      .get(to.conversationId),
  ).toEqual({ unread_count: 2, preview: 'Report' });
});

it('L06 §5.10: raises the session before the message exists, and names the run', () => {
  const { to, post, runId } = setup([text('Report')]);
  const visible: number[] = [];
  h.ctx.taint.raise = vi.fn(() => void visible.push(messages(to.conversationId).length));
  const first = post({ taint: 'tainted' });
  post({ taint: 'exposed' });
  if (first.status !== 'posted') throw new Error('refused');
  expect(visible).toEqual([0, 1]);
  expect(vi.mocked(h.ctx.taint.raise).mock.calls.map((call) => call.slice(0, 3))).toEqual([
    [first.sessionId, 'tainted', `delivered:${runId}`],
    [first.sessionId, 'exposed', `delivered:${runId}`],
  ]);
  const delivered = h.db.conn
    .prepare(
      "select payload->>'$.deliveredBy' from session_events where session_id=? and type='message.created' order by seq",
    )
    .pluck()
    .all(first.sessionId);
  expect(delivered.map((value) => JSON.parse(String(value)) as unknown)).toEqual([
    { runId, taint: 'tainted' },
    { runId, taint: 'exposed' },
  ]);
});

it('L06 §2.4: a result above 64 KB is split, and only the first event names the run', () => {
  const long = 'häfen und gezeiten\n'.repeat(8_000);
  const { to, post, runId } = setup([text(long)]);
  post();
  const got = messages(to.conversationId)[0]?.text.replaceAll('\n', '');
  expect(got).toBe(long.replaceAll('\n', ''));
  const events = h.db.conn
    .prepare(
      `select e.type, length(cast(e.payload as blob)) size, payload->>'$.deliveredBy.runId' run
         from session_events e join sessions s on s.id=e.session_id
        where s.conversation_id=? and e.type like 'message.%' order by e.seq`,
    )
    .all(to.conversationId) as { type: string; size: number; run: string | null }[];
  expect(events.length).toBeGreaterThan(3);
  expect(events[0]).toMatchObject({ type: 'message.created', run: runId });
  for (const event of events) expect(event.size).toBeLessThan(65_536);
  expect(events.slice(1).every((event) => event.run === null)).toBe(true);
});

it('L19 §5.5: the author joins after its message, in the same transaction', () => {
  const { from, to, post } = setup([text('Report')]);
  join.mockImplementation(() => {
    expect(messages(to.conversationId)).toHaveLength(1);
    return true;
  });
  const result = post();
  if (result.status !== 'posted') throw new Error('refused');
  expect(join).toHaveBeenCalledExactlyOnceWith(h.ctx, expect.anything(), {
    conversationId: to.conversationId,
    sessionId: result.sessionId,
    agentId: from.agentId,
    via: 'destination',
    principal: 'system',
  });
});

it('L06 §5.10: a refused membership undoes the message and the taint', () => {
  const { post } = setup([text('Report')]);
  const before = written();
  join.mockImplementation(() => {
    throw new KodaError('channel.too_many_members');
  });
  expect(() => post()).toThrow(expect.objectContaining({ code: 'channel.too_many_members' }));
  expect(written()).toEqual(before);
});

it('L06 §4.3: an archived conversation receives the message and stays archived', () => {
  const { to, post } = setup([text('Report')]);
  h.db.write((tx) =>
    tx.conn
      .prepare("update conversations set status='archived', archived_at=1 where id=?")
      .run(to.conversationId),
  );
  expect(post().status).toBe('posted');
  const status = h.db.conn.prepare('select status from conversations where id=?').pluck();
  expect(status.get(to.conversationId)).toBe('archived');
});

it('L06 §5.10: a refusal writes nothing', () => {
  const { to, post } = setup([text('Report')]);
  const before = written();
  const refused = (code: string, patch: Partial<RunDelivery> = {}) => {
    expect(post(patch)).toEqual({ status: 'refused', code });
    expect(written()).toEqual(before);
  };
  refused('conversation.not_found', { conversationId: h.ids.next('cnv') });
  refused('agent.not_found', { agentId: h.ids.next('agt') });
  refused('message.not_found', { content: { fromMessageId: h.ids.next('msg') } });
  refused('message.not_found', { content: { blocks: [decision] } });
  // Another run's message is not this run's to deliver.
  refused('message.not_found', { runId: h.ids.next('run') });
  h.ctx.maintenance.add(to.conversationId);
  refused('conversation.busy');
  h.ctx.maintenance.delete(to.conversationId);
  h.ctx.taint.raise = undefined as never;
  refused('guardrail.denied', { taint: 'tainted' });
  const patch = (sql: string) =>
    h.db.write((tx) =>
      tx.conn.prepare(`update conversations set ${sql} where id=?`).run(to.conversationId),
    );
  patch("origin='import'");
  refused('conversation.read_only');
  patch("origin='user', deleted_at=1");
  refused('conversation.not_found');
});

it('L06 §5.10: an answer that was cut short is no result', () => {
  expect(setup([text('Half')], 'stopped').post()).toEqual({
    status: 'refused',
    code: 'message.not_found',
  });
});
