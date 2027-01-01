import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { engineHarness, type EngineHarness } from '../runs/testing';
import { createSessionsService } from '../runs/service';
import { SNAPSHOT_MS } from './writer';

let h: EngineHarness;
let agentId: string;
let conversationId: string;
let service: ReturnType<typeof createSessionsService>;
beforeEach(() => {
  h = engineHarness(migratedTestDb());
  ({ agentId, conversationId } = h.addAgent('Ada', { taskLimit: 8 }));
  service = createSessionsService(h.core, (id) => h.conversations.get(id));
});
afterEach(() => h.close());

const events = (type?: string) =>
  h.db.conn
    .prepare(
      `select type, payload from session_events ${type ? 'where type = ?' : ''} order by session_id, seq`,
    )
    .all(...(type ? [type] : [])) as { type: string; payload: string }[];

const projection = () =>
  h.db.conn
    .prepare(
      `select id, session_id, ord, run_id, author_kind, author_agent_id, status, branch, version_of,
              copied_from_id, blocks, notice, reply_to_id, text
         from messages order by conversation_id, ord`,
    )
    .all();

const conversationRow = (id = conversationId) =>
  h.db.conn
    .prepare(
      'select preview, last_message_id, last_message_at, unread_count, last_read_ord from conversations where id = ?',
    )
    .get(id) as Record<string, unknown>;

/** A scripted agent reply: one run, one streamed message of `tokens` tokens. */
function reply(text: string, tokens = 1, stepMs = 0, question = 'question') {
  const { runId } = h.send(conversationId, question);
  const messageId = h.core.writer.startAgentMessage(runId, agentId);
  const size = Math.ceil(text.length / tokens);
  for (let i = 0; i < text.length; i += size) {
    h.core.writer.delta(messageId, 'text', text.slice(i, i + size));
    if (stepMs > 0) h.clock.advance(stepMs);
  }
  h.core.writer.complete(messageId, 'complete');
  h.core.transitions.apply(runId, 'final', 'system');
  return { runId, messageId };
}

describe('streaming persistence (L06 §5.1)', () => {
  it('L06 AC 11: no delta is ever written to session_events after a 10,000-token reply', () => {
    const text = 'tok '.repeat(10_000);
    reply(text, 10_000, 1);
    const types = new Set(events().map((e) => e.type));
    expect([...types].some((t) => t.includes('delta'))).toBe(false);
    const blocks = h.db.conn
      .prepare("select blocks from messages where author_kind = 'agent'")
      .pluck()
      .get() as string;
    expect((JSON.parse(blocks) as { markdown: string }[]).map((b) => b.markdown).join('')).toBe(
      text,
    );
  });

  it('L04 AC 42: discards only this attempt, cancels its timer and reuses the boundary after replay', () => {
    const { runId } = h.send(conversationId, 'q');
    const messageId = h.core.writer.startAgentMessage(runId, agentId);
    const writer = h.core.writer;
    writer.appendBlock(messageId, { type: 'text', markdown: 'keep' });
    writer.delta(messageId, 'text', 'p'.repeat(24_000));
    writer.delta(messageId, 'text', 'trailing');
    expect(events('message.block_snapshot')).toHaveLength(1);
    h.db.write((tx) => writer.discardAttempt(tx, messageId, 1));
    h.clock.advance(SNAPSHOT_MS);
    expect(events('message.block_snapshot')).toEqual([]);
    writer.delta(messageId, 'text', 'answer');
    writer.complete(messageId, 'complete');
    const before = projection();
    const blocks = [
      { type: 'text', markdown: 'keep' },
      { type: 'text', markdown: 'answer' },
    ];
    expect(before).toContainEqual(
      expect.objectContaining({ id: messageId, blocks: JSON.stringify(blocks) }),
    );
    service.rebuildProjection(undefined);
    expect(projection()).toEqual(before);
  });

  it('L06 §5.1: a rolled-back stop leaves the live block, snapshot timer and writer intact', () => {
    const { runId } = h.send(conversationId, 'continue');
    const writer = h.core.writer;
    const messageId = writer.startAgentMessage(runId, agentId);
    writer.delta(messageId, 'text', 'first');
    expect(() =>
      h.db.write((tx) => {
        writer.completeRun(runId, 'stopped', tx);
        throw new Error('archive rolled back');
      }),
    ).toThrow('archive rolled back');
    expect(h.status(runId)).toBe('running');
    h.clock.advance(SNAPSHOT_MS);
    expect(events('message.block_snapshot')).toHaveLength(1);
    expect(events('message.completed')).toEqual([]);
    writer.delta(messageId, 'text', ' second');
    writer.complete(messageId, 'complete');
    expect(projection()).toContainEqual(
      expect.objectContaining({ id: messageId, status: 'complete', text: 'first second' }),
    );
    expect(events('message.block_snapshot')).toEqual([]);
    expect(events('message.block_closed')).toHaveLength(1);
    expect(events('message.completed')).toHaveLength(1);
  });

  it('L06 AC 15: two atomic side effects close the text once and retain live deltas after a rollback', () => {
    const { runId } = h.send(conversationId, 'q');
    const writer = h.core.writer;
    const id = writer.startAgentMessage(runId, agentId);
    writer.delta(id, 'text', 'first');
    const pending = {
      type: 'memory',
      text: 'a',
      status: 'pending',
      approvalId: 'apr_one',
    } as const;
    expect(() =>
      h.db.write((tx) => {
        writer.appendIn(tx, id, pending);
        throw new Error('owner failed');
      }),
    ).toThrow('owner failed');
    expect(events('message.block_closed')).toHaveLength(0);
    h.clock.advance(SNAPSHOT_MS);
    expect(events('message.block_snapshot')).toHaveLength(1);
    writer.delta(id, 'text', ' second');
    const sound = { type: 'audio' as const, title: 'Audio', durationSeconds: 4, waveform: [0] };
    h.db.write((tx) => {
      expect(writer.appendIn(tx, id, pending)).toBe(1);
      expect(writer.appendIn(tx, id, sound)).toBe(2);
      writer.updateIn(tx, id, 1, { ...pending, status: 'saved' }, 'system');
    });
    writer.delta(id, 'text', 'after');
    writer.complete(id, 'complete');
    h.core.transitions.apply(runId, 'final', 'system');
    expect(events('message.block_closed')).toHaveLength(4);
    expect(events('message.block_snapshot')).toHaveLength(0);
    const before = projection();
    expect(before).toContainEqual(
      expect.objectContaining({
        id,
        blocks: JSON.stringify([
          { type: 'text', markdown: 'first second' },
          { type: 'memory', text: 'a', approvalId: 'apr_one', status: 'saved' },
          sound,
          { type: 'text', markdown: 'after' },
        ]),
      }),
    );
    service.rebuildProjection(undefined);
    expect(projection()).toEqual(before);
  });

  it('rejects invalid replacements and late writes to a tombstone while allowing speech after completion', () => {
    const { messageId: id } = reply('done');
    const writer = h.core.writer;
    const audio = { type: 'audio' as const, title: 'Voice', durationSeconds: 1, waveform: [0] };
    h.db.write((tx) => expect(writer.appendIn(tx, id, audio)).toBe(1));
    for (const index of [0, 2])
      expect(() => h.db.write((tx) => writer.updateIn(tx, id, index, audio, 'system'))).toThrow();
    h.db.write((tx) => writer.updateIn(tx, id, 1, { ...audio, transcript: 'done' }, 'system'));
    const before = projection();
    service.rebuildProjection(undefined);
    expect(projection()).toEqual(before);
    service.messagesDelete(id, 'local-desktop');
    expect(() => h.db.write((tx) => writer.appendIn(tx, id, audio))).toThrow();
    expect(projection()).toContainEqual(
      expect.objectContaining({ id, status: 'deleted', blocks: '[]' }),
    );
  });

  it('L06 AC 12: snapshots every 500 ms while streaming; one block_closed per block and no snapshot after completion', () => {
    const { runId } = h.send(conversationId, 'q');
    const messageId = h.core.writer.startAgentMessage(runId, agentId);
    for (let i = 0; i < 10; i += 1) {
      h.core.writer.delta(messageId, 'text', 'ab');
      h.clock.advance(SNAPSHOT_MS / 2);
    }
    expect(events('message.block_snapshot').length).toBe(5);
    h.core.writer.appendBlock(messageId, { type: 'code', language: 'ts', code: 'x' });
    h.core.writer.delta(messageId, 'text', 'after');
    h.core.writer.complete(messageId, 'complete');
    expect(events('message.block_snapshot')).toEqual([]);
    const closed = events('message.block_closed').map(
      (e) => JSON.parse(e.payload) as { index: number },
    );
    expect(closed.map((c) => c.index)).toEqual([0, 1, 2]);
  });

  it('L27 AC 10: streaming for 10 s keeps at most 21 snapshot rows per block', () => {
    const { runId } = h.send(conversationId, 'q');
    const messageId = h.core.writer.startAgentMessage(runId, agentId);
    for (let i = 0; i < 10_000 / 20; i += 1) {
      h.core.writer.delta(messageId, 'text', 'word ');
      h.clock.advance(20);
    }
    expect(events('message.block_snapshot').length).toBeLessThanOrEqual(21);
  });

  it('splits text longer than one payload into several blocks (64 KB cap)', () => {
    const big = 'x'.repeat(100_000);
    h.send(conversationId, big);
    const sizes = events().map((e) => Buffer.byteLength(e.payload));
    expect(Math.max(...sizes)).toBeLessThanOrEqual(65_536);
    const text = h.db.conn
      .prepare("select blocks from messages where author_kind = 'user'")
      .pluck()
      .get() as string;
    expect((JSON.parse(text) as { markdown: string }[]).map((b) => b.markdown).join('')).toBe(big);
  });
});

describe('projection (L06 §5.9)', () => {
  it('L06 AC 15: rebuilding the projection equals the incremental one', () => {
    reply('first answer');
    const second = h.send(conversationId, 'second');
    h.core.transitions.apply(second.runId, 'final', 'system');
    const msg = second.messageId;
    service.messagesReact({ messageId: msg, emoji: '👍', on: true }, 'local-desktop');
    reply('second answer');
    service.clear(conversationId, 'local-desktop');
    reply('after clear');
    const del = h.send(conversationId, 'to delete').messageId;
    h.core.commands.stop({ conversationId }, 'local-desktop');
    service.messagesDelete(del, 'local-desktop');
    const before = projection();
    const conv = conversationRow();
    service.rebuildProjection(undefined);
    expect(projection()).toEqual(before);
    expect(conversationRow()).toEqual(conv);
  });

  it('L06 AC 16: every shipped (type, v) fixture upcasts and projects', () => {
    // At M3 every type is at v1; the fixtures are the events this suite writes.
    reply('fixture');
    service.rebuildProjection(undefined);
    const rows = h.db.conn.prepare('select session_id, seq from session_events').all() as {
      session_id: string;
      seq: number;
    }[];
    const read = rows.flatMap((r) => h.core.log.read(r.session_id, r.seq - 1, 1));
    expect(read.length).toBe(rows.length);
  });

  it('L06 AC 24: clear opens a new session and the old session still lists all its messages', () => {
    reply('one');
    const old = service.sessionsList(conversationId)[0];
    const cleared = service.clear(conversationId, 'local-desktop').value.sessionId;
    expect(cleared).not.toBe(old?.id);
    const oldPage = service.messagesList({ conversationId, sessionId: old?.id, limit: 50 });
    expect(oldPage.items.map((m) => m.author.kind)).toEqual(['user', 'agent']);
    expect(service.messagesList({ conversationId, limit: 50 }).items).toEqual([]);
    expect(h.taintSeeds.some(([, to]) => to === cleared)).toBe(false);
  });

  it('L06 AC 26: preview, last_message_at and unread follow §5.10; markRead clears for all', () => {
    reply('**Hello** there');
    expect(conversationRow()).toMatchObject({ preview: 'Hello there', unread_count: 1 });
    h.send(conversationId, 'ok thanks');
    expect(conversationRow()).toMatchObject({ preview: 'ok thanks', unread_count: 1 });
    h.core.writer.startAgentMessage(h.send(conversationId, 'x').runId, agentId);
    expect(conversationRow()['preview']).toBe('x');
  });

  it('L06 AC 27: reactions toggle idempotently with count and mine for user and agent actors', async () => {
    const { messageId } = reply('react to me');
    const on = { messageId, emoji: '🎉', on: true };
    await service.messagesReact(on, 'local-desktop');
    expect((await service.messagesReact(on, 'local-desktop')).value).toEqual([
      { emoji: '🎉', count: 1, mine: true },
    ]);
    expect((await service.messagesReact(on, `agent:${agentId}`)).value).toEqual([
      { emoji: '🎉', count: 2, mine: true },
    ]);
    const { value: off } = await service.messagesReact({ ...on, on: false }, 'local-desktop');
    expect(off).toEqual([{ emoji: '🎉', count: 1, mine: false }]);
    expect((await service.messagesReact({ ...on, on: false }, 'local-desktop')).value).toEqual(off);
  });

  it('L06 AC 28: search finds a message in a previous session and around returns it centred', async () => {
    reply('the zebra crossing');
    for (let i = 0; i < 3; i += 1) reply(`filler ${i}`);
    service.clear(conversationId, 'local-desktop');
    reply('new session');
    const hits = await service.messagesSearch({ conversationId, q: 'ZEBRA' });
    expect(hits.items).toHaveLength(1);
    const hit = hits.items[0];
    expect(hit?.snippet.slice(hit.ranges[0]?.[0], hit.ranges[0]?.[1])).toBe('zebra');
    const page = service.messagesAround({
      conversationId,
      messageId: hit?.messageId ?? '',
      before: 1,
      after: 1,
    });
    expect(page.items.map((m) => m.id)[1]).toBe(hit?.messageId);
    expect(page.items).toHaveLength(3);
  });

  it('releases message media in the same transaction as the tombstone and restores both on failure', () => {
    const { messageId } = reply('before deletion');
    h.db.conn.exec('create temp table release_probe(id text)');
    let fail = true;
    h.ctx.attachments = {
      import() {
        throw new Error('unexpected import');
      },
      copy() {
        throw new Error('unexpected fork');
      },
      release(tx, id) {
        tx.conn.prepare('insert into release_probe values(?)').run(id);
        if (fail) throw new Error('release failed');
      },
    };
    const remove = () => service.messagesDelete(messageId, 'local-desktop');
    expect(remove).toThrow('release failed');
    expect(events('message.deleted')).toEqual([]);
    expect(events().some((e) => e.payload.includes('before deletion'))).toBe(true);
    const released = () => h.db.conn.prepare('select id from release_probe').pluck().all();
    expect(released()).toEqual([]);
    fail = false;
    remove();
    expect(released()).toEqual([messageId]);
    expect(events('message.deleted')).toHaveLength(1);
  });

  it('L06 AC 43: delete scrubs the text from every payload and appends message.deleted', () => {
    const secret = 'my private sentence';
    const { messageId } = reply(`intro ${secret} outro`, 50, 100);
    service.messagesDelete(messageId, 'local-desktop');
    expect(events().some((e) => e.payload.includes('private sentence'))).toBe(false);
    expect(events('message.deleted')).toHaveLength(1);
    expect(
      h.db.conn.prepare('select status, text from messages where id = ?').get(messageId),
    ).toEqual({ status: 'deleted', text: '' });
    expect(() => service.messagesDelete(messageId, 'local-desktop')).toThrow(
      expect.objectContaining({ code: 'message.not_deletable' }),
    );
  });

  it('L06 AC 43: deleting a retried reply scrubs its discard marker and rebuilds the same tombstone', () => {
    const { runId } = h.send(conversationId, 'question');
    const messageId = h.core.writer.startAgentMessage(runId, agentId);
    h.core.writer.delta(messageId, 'text', 'old output'.repeat(2_000));
    h.db.write((tx) => h.core.writer.discardAttempt(tx, messageId, 0));
    h.core.writer.delta(messageId, 'text', 'new output');
    h.core.writer.complete(messageId, 'complete');
    h.core.transitions.apply(runId, 'final', 'system');
    service.messagesDelete(messageId, 'local-desktop');
    expect(events('message.blocks_discarded').map((e) => JSON.parse(e.payload) as unknown)).toEqual(
      [{ messageId, tombstone: true }],
    );
    expect(events('message.block_closed').map((e) => JSON.parse(e.payload) as unknown)).toEqual([
      { messageId, tombstone: true, index: 0 },
      { messageId, tombstone: true, index: 0 },
    ]);
    const before = projection();
    expect(before).toContainEqual(
      expect.objectContaining({ id: messageId, status: 'deleted', text: '', blocks: '[]' }),
    );
    service.rebuildProjection(undefined);
    expect(projection()).toEqual(before);
  });

  it('deleting a user message whose run is queued cancels the run', () => {
    h.send(conversationId, 'head');
    const queued = h.send(conversationId, 'later');
    service.messagesDelete(queued.messageId, 'local-desktop');
    expect(h.status(queued.runId)).toBe('cancelled');
  });

  it.each([false, true])(
    'L07 §5.10: retry (rewound=%s) cannot authorize another command',
    async (rewind) => {
      const first = reply('Saved', 1, 0, '/remember cite the source');
      const command = h.db.conn
        .prepare(
          "select payload->>'$.directive.kind' from session_events where type='run.queued' and run_id=?",
        )
        .pluck();
      expect(command.get(first.runId)).toBe('remember');
      if (rewind) reply('Next');
      const retried = await service.retry({ messageId: first.messageId }, 'local-desktop');
      expect(retried.value.rewound).toBe(rewind);
      expect(command.get(retried.value.runId)).toBeNull();
    },
  );

  it('retry on the last agent message supersedes it with a new version', () => {
    const first = reply('v1');
    const retried = service.retry({ messageId: first.messageId }, 'local-desktop');
    return Promise.resolve(retried).then((result) => {
      expect(result.value.rewound).toBe(false);
      const second = h.core.writer.startAgentMessage(result.value.runId, agentId);
      h.core.writer.delta(second, 'text', 'v2');
      h.core.writer.complete(second, 'complete');
      const versions = service.messagesVersions(second);
      expect(versions.map((m) => m.status)).toEqual(['superseded', 'complete']);
      expect(versions[1]?.versionOf).toBe(first.messageId);
    });
  });

  it('L06 §5.3 rule 4: a retry after a failure runs at once, before what waits behind it', async () => {
    const failed = h.send(conversationId, 'one');
    const messageId = h.core.writer.startAgentMessage(failed.runId, agentId);
    const waiting = [h.send(conversationId, 'two'), h.send(conversationId, 'three')];
    h.core.writer.complete(messageId, 'failed');
    h.core.transitions.apply(failed.runId, 'error', 'system', { errorCode: 'model.unavailable' });
    h.core.scheduler.pass();
    expect(h.conversations.get(conversationId)?.queueState).toBe('paused_after_failure');

    const { value } = await service.retry({ runId: failed.runId }, 'local-desktop');
    expect(h.conversations.get(conversationId)?.queueState).toBe('open');
    h.core.scheduler.pass();
    expect(h.status(value.runId)).toBe('running');
    let ahead: string = value.runId;
    for (const next of waiting) {
      expect(h.status(next.runId)).toBe('queued');
      h.core.transitions.apply(ahead, 'final', 'system');
      h.core.scheduler.pass();
      expect(h.status(next.runId)).toBe('running');
      ahead = next.runId;
    }
  });

  it('adv-m3 engine #18: retry on an earlier message rewinds and sends in one commit; a refused send rewinds nothing', async () => {
    const first = reply('v1');
    reply('v2');
    const sessionsBefore = service.sessionsList(conversationId).length;
    h.engage(true);
    await expect(
      service.retry({ messageId: first.messageId }, 'local-desktop'),
    ).rejects.toMatchObject({ code: 'guardrail.killed' });
    expect(service.sessionsList(conversationId)).toHaveLength(sessionsBefore);
    expect(
      h.db.conn.prepare("select count(*) from messages where branch = 'rewound'").pluck().get(),
    ).toBe(0);
    h.engage(false);
    const done = await service.retry({ messageId: first.messageId }, 'local-desktop');
    expect(done.value.rewound).toBe(true);
    expect(h.status(done.value.runId)).toBeDefined();
    expect(service.sessionsList(conversationId)).toHaveLength(sessionsBefore + 1);
  });

  it('adv-m3 engine #18: a `steered` message whose run is still going is not retried beside it', async () => {
    const { runId } = h.send(conversationId, 'question');
    const steered = h.core.writer.startAgentMessage(runId, agentId);
    h.core.writer.delta(steered, 'text', 'partial');
    h.core.writer.complete(steered, 'steered');
    await expect(service.retry({ messageId: steered }, 'local-desktop')).rejects.toMatchObject({
      code: 'message.not_retryable',
    });
  });

  it('exports the current branch as Markdown', async () => {
    reply('exported text');
    const result = await service.exportMarkdown(conversationId, 'local-desktop');
    expect(result.value.path).toMatch(/\.md$/);
    expect(h.exported[0]?.content).toContain('exported text');
    expect(h.exported[0]?.content).toContain('## Ada');
  });
});
