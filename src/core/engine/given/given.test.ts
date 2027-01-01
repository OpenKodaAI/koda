import type { Id } from '@koda/contracts/ids';
import type { LinkInput } from '@koda/contracts/link/run-bundle';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { attendedRun } from '../queue/check-run';
import { engineHarness, type EngineHarness } from '../runs/testing';
import { createGivenRuns, type GivenRuns, type HistoryMessage } from '.';

const P = 'local-desktop' as const;
const RUN = 'run_01J00000000000000000000001' as Id<'run'>;
const NEXT = 'run_01J00000000000000000000002' as Id<'run'>;
const msg = (n: number) => `msg_01J0000000000000000000000${n}` as Id<'msg'>;

let host: EngineHarness;
let given: GivenRuns;
let agentId: string;
let conversationId: string;
beforeEach(() => {
  host = engineHarness(migratedTestDb());
  given = createGivenRuns(host.ctx, host.core.transitions, host.core.commands);
  ({ agentId } = host.addAgent('Ada'));
  conversationId = host.extraConversation(agentId);
});
afterEach(() => host.close());

const says = (n: number, markdown: string): LinkInput => ({
  messageId: msg(n),
  author: 'user',
  blocks: [{ type: 'text', markdown }],
  attachments: [],
});
const start = (runId: Id<'run'>, input: LinkInput, extra = {}) =>
  host.db.write((tx) =>
    given.start(tx, {
      ...attendedRun('user', P),
      ...{ runId, conversationId, agentId, input },
      ...{ sessionId: null, nextOrd: 1, taint: [], ...extra },
    }),
  );
const rows = (sql: string, ...args: unknown[]) => host.db.conn.prepare(sql).all(...args);
const history: HistoryMessage[] = [
  { id: msg(1), ord: 1, author: { kind: 'user' }, blocks: says(1, 'Where is the ferry?').blocks },
  {
    ...{ id: msg(2), ord: 2, author: { kind: 'agent', agentId: 'agt_01J00000000000000000000009' } },
    ...{ blocks: says(2, 'At pier four.').blocks, replyToId: msg(1) },
  },
];

describe('L24b §5.15: a run that the desktop of a host asks for', () => {
  it('goes on from the history it was given, which is not part of its own session', () => {
    const { sessionId } = host.db.write((tx) => {
      const seed = given.seed(tx, { conversationId, messages: history, principal: P });
      return given.start(tx, {
        ...attendedRun('user', P),
        ...{ runId: RUN, conversationId, agentId, input: says(3, 'And now?') },
        ...{ sessionId: null, continues: seed, nextOrd: 3, taint: [] },
      });
    });
    expect(
      rows('select text, ord, session_id = ? as own from messages order by ord', sessionId),
    ).toEqual([
      { text: 'Where is the ferry?', ord: 1, own: 0 },
      { text: 'At pier four.', ord: 2, own: 0 },
      { text: 'And now?', ord: 3, own: 1 },
    ]);
    expect(
      rows('select seed, status, parent_seq > 0 as goesOn from sessions order by rowid'),
    ).toEqual([
      { seed: 'empty', status: 'closed', goesOn: null },
      { seed: 'inherit', status: 'active', goesOn: 1 },
    ]);
    expect(host.run(RUN)['status']).toBe('queued');
  });

  it('takes the same history again when the desktop starts anew', () => {
    const seed = () =>
      host.db.write((tx) => given.seed(tx, { conversationId, messages: history, principal: P }));
    seed();
    start(RUN, says(3, 'And now?'));
    seed();
    const copies = rows(
      `select a.text, b.text as answers from messages a left join messages b on b.id = a.reply_to_id
        where a.text = 'At pier four.' and b.session_id = a.session_id`,
    );
    expect(copies).toHaveLength(2);
    expect(rows("select count(*) as n from sessions where status = 'active'")).toEqual([{ n: 0 }]);
  });
});

it('L24b §5.15: a model that the host cannot reach is named when the run starts', () => {
  const to = 'prv_01J00000000000000000000001:sonnet';
  const { sessionId } = start(RUN, says(1, 'Hello'), { unreachable: [to] });
  expect(
    rows(
      "select payload->>'$.reason' as reason, payload->>'$.to' as model from session_events where session_id = ? and type = 'model.fallback_blocked'",
      sessionId,
    ),
  ).toEqual([{ reason: 'unreachable', model: to }]);
  expect(rows("select notice->>'$.key' as key from messages where author_kind = 'system'")).toEqual(
    [{ key: 'run.notice.model_fallback_unreachable' }],
  );
});

describe('L24b §5.24: what a desktop does to a session of its host', () => {
  const working = () => {
    const { sessionId } = start(RUN, says(1, 'Look for the ferry'));
    host.core.transitions.apply(RUN, 'dispatch', 'system');
    return sessionId;
  };
  const steer = (runId: string, input: LinkInput) =>
    host.db.write((tx) => given.steer(tx, runId, input, P));

  it('steers the run at work with the message that the desktop named', () => {
    const sessionId = working();
    expect(steer(RUN, says(2, 'The red one'))).toBe(true);
    expect(rows('select id, text, run_id from messages order by ord').at(-1)).toEqual({
      ...{ id: msg(2), text: 'The red one', run_id: RUN },
    });
    expect(
      rows("select 1 from session_events where session_id = ? and type = 'run.steered'", sessionId),
    ).toHaveLength(1);
  });

  it('writes nothing when the run has ended or has not begun', () => {
    working();
    start(NEXT, says(2, 'Then the train'), { sessionId: host.run(RUN)['session_id'] });
    expect(steer(NEXT, says(3, 'The blue one'))).toBe(false);
    host.core.transitions.apply(RUN, 'final', 'system');
    expect(steer(RUN, says(4, 'The red one'))).toBe(false);
    expect(rows('select id from messages')).toHaveLength(2);
  });

  it('closes a session with what still runs in it, and only once', () => {
    const sessionId = working();
    const close = () => host.db.write((tx) => given.close(tx, sessionId, P));
    close();
    expect(host.run(RUN)['status']).toBe('cancelled');
    const closed = () =>
      rows(
        "select 1 from session_events where session_id = ? and type = 'session.closed'",
        sessionId,
      );
    expect(closed()).toHaveLength(1);
    close();
    expect(closed()).toHaveLength(1);
    // The next run of the conversation opens a session of its own.
    expect(start(NEXT, says(2, 'Again')).sessionId).not.toBe(sessionId);
  });
});
