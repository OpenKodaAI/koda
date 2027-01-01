import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { migratedTestDb } from '../db/testing';
import { createHistoryImporter } from './history-import';
import { createSessionsService } from './runs/service';
import { engineHarness, type EngineHarness } from './runs/testing';

let h: EngineHarness;
beforeEach(() => {
  h = engineHarness(migratedTestDb());
});
afterEach(() => h.close());

function fixture() {
  const { agentId } = h.addAgent('Historian');
  const conversationId = h.ids.next('cnv'),
    first = h.ids.next('ses'),
    last = h.ids.next('ses');
  const question = h.ids.next('msg'),
    answer = h.ids.next('msg'),
    prior = h.ids.next('msg');
  const taints: string[] = [];
  const transfer = createHistoryImporter(h.ctx, {
    raise(id, level, reason, tx) {
      expect(tx.conn).toBe(h.db.conn);
      expect([level, reason]).toEqual(['tainted', 'import']);
      taints.push(id);
    },
  });
  const request = {
    conversation: {
      id: conversationId,
      title: 'Read only',
      parentConversationId: h.ids.next('cnv'),
      forkedFromMessageId: prior,
    },
    sessions: [{ id: first }, { id: last, parentSessionId: first }],
    messages: [
      {
        id: question,
        sessionId: first,
        conversationId,
        ord: 2,
        createdAt: '2026-02-05T03:00:00Z',
        author: { kind: 'user' as const },
        blocks: [{ type: 'text' as const, markdown: 'Find the old lighthouse' }],
        replyToId: prior,
      },
      {
        id: answer,
        sessionId: last,
        conversationId,
        ord: 7,
        createdAt: '2026-02-06T03:00:00Z',
        author: { kind: 'agent' as const, agentId: h.ids.next('agt') },
        blocks: [{ type: 'text' as const, markdown: 'Near the pier' }],
        replyToId: question,
      },
    ],
    agentId,
    ids: new Map<string, string>(),
    copiedBlobs: new Set<string>(),
  };
  const replay = () => h.db.write((tx) => transfer.importHistory(tx, request));
  return { request, taints, replay, transfer, question, answer, first, last, agentId };
}

it('L06 AC 61: remaps two archived sessions and their replies through the log and allows only a fork to continue', async () => {
  const { request, taints, replay, question, answer, first, last, agentId } = fixture();
  const service = createSessionsService(h.core, (id) => h.conversations.get(id));
  const { conversationId } = replay();
  expect(conversationId).not.toBe(request.conversation.id);
  expect(h.conversations.get(conversationId)).toMatchObject({
    status: 'archived',
    origin: 'import',
  });
  const { conn } = h.db;
  expect(
    conn
      .prepare(
        'select parent_conversation_id,forked_from_message_id,active_session_id,queue_state from conversations where id=?',
      )
      .get(conversationId),
  ).toEqual({
    parent_conversation_id: null,
    forked_from_message_id: null,
    active_session_id: null,
    queue_state: 'open',
  });
  expect(taints).toHaveLength(2);
  expect(taints).not.toContain(first);
  expect(taints).not.toContain(last);
  expect(
    conn.prepare('select parent_session_id,status from sessions where id=?').get(taints[1]),
  ).toMatchObject({ parent_session_id: taints[0], status: 'closed' });
  for (const session of taints) {
    const events = conn
      .prepare(
        "select type,json_extract(payload,'$.reason') reason,json_extract(payload,'$.imported') imported from session_events where session_id=? order by seq",
      )
      .all(session);
    expect(events).toEqual([
      { type: 'session.opened', reason: 'import', imported: null },
      { type: 'message.created', reason: null, imported: 1 },
      { type: 'session.closed', reason: 'import', imported: null },
    ]);
  }
  const read = () => service.messagesList({ conversationId, limit: 5 }).items;
  const [old, newer] = read();
  if (!old || !newer) throw new Error('No archive');
  expect(old.id).not.toBe(question);
  expect(newer.id).not.toBe(answer);
  expect(old.replyToId).toBeUndefined();
  expect(newer).toMatchObject({
    replyToId: old.id,
    author: { kind: 'agent', agentId },
    status: 'complete',
  });
  expect((await service.messagesSearch({ conversationId, q: 'lighthouse' })).items).toMatchObject([
    { messageId: old.id, ord: 2 },
  ]);
  expect((await service.messagesSearch({ conversationId, q: 'pier' })).items).toMatchObject([
    { messageId: newer.id, ord: 7 },
  ]);
  service.rebuildProjection(undefined);
  expect(read()).toEqual([old, newer]);
  expect(() => h.send(conversationId, 'Try to resume')).toThrow(
    expect.objectContaining({ code: 'conversation.read_only' }),
  );
  for (const table of ['runs', 'steps', 'approvals'])
    expect(
      conn
        .prepare('select count(*) from ' + table)
        .pluck()
        .get(),
    ).toBe(0);
  const fork = (await service.fork({ fromMessageId: newer.id }, 'local-desktop')).value;
  expect(h.taintSeeds[0]?.[0]).toBe(taints[1]);
  expect(fork.origin).toBe('fork');
  const [q, a] = service.messagesList({ conversationId: fork.id, limit: 5 }).items;
  expect(a?.replyToId).toBe(q?.id);
  expect(h.send(fork.id, 'Continue').runId).toBeTruthy();
});

it('keeps only representable content and refuses references outside the verified copy set', () => {
  const { request, transfer, replay } = fixture();
  const msg = request.messages[0];
  if (!msg) throw new Error('No fixture');
  for (const value of [
    { ...msg, blocks: [{ type: 'external-action' }] },
    { ...msg, sessionId: h.ids.next('ses') },
    { ...msg, blocks: [{ type: 'text', markdown: '![](koda-blob://blb_' + '0'.repeat(64) + ')' }] },
  ])
    expect(() => transfer.prepareHistory({ ...request, messages: [value] })).toThrow(
      expect.objectContaining({ code: 'rpc.invalid_input' }),
    );
  Object.assign(msg, {
    attachments: [
      { name: 'recording', mime: 'audio/wav', sizeBytes: 10, blobId: 'blb_' + 'a'.repeat(64) },
    ],
  });
  expect(() => replay()).toThrow(expect.objectContaining({ code: 'rpc.invalid_input' }));
  expect(
    h.db.conn.prepare("select count(*) from conversations where origin='import'").pluck().get(),
  ).toBe(0);
});

it('rolls back sessions, events and attachment work if the second owner cannot bind', () => {
  const { replay, request } = fixture();
  const digest = 'blb_' + '2'.repeat(64);
  request.copiedBlobs.add(digest);
  for (const msg of request.messages)
    Object.assign(msg, {
      attachments: [{ name: 'a', mime: 'text/plain', sizeBytes: 5, blobId: digest }],
    });
  let calls = 0;
  h.ctx.attachments = {
    import(tx, id, files) {
      expect(files[0]?.blobId).toBe(digest);
      expect(tx.conn.prepare('select 1 from messages where id=?').get(id)).toBeDefined();
      if (++calls === 2) throw new Error('fail owner');
    },
    copy() {
      throw new Error('unexpected');
    },
  };
  expect(() => replay()).toThrow('fail owner');
  expect(calls).toBe(2);
  for (const table of ['sessions', 'session_events', 'messages'])
    expect(
      h.db.conn
        .prepare('select count(*) from ' + table)
        .pluck()
        .get(),
    ).toBe(0);
});

it('remaps archive parent references across conversations and cannot target a live row', () => {
  const { transfer, request, agentId, answer } = fixture();
  const a = transfer.prepareHistory(request);
  const b = transfer.prepareHistory({
    conversation: {
      id: h.ids.next('cnv'),
      title: 'Linked',
      parentConversationId: a.conversation.id,
      forkedFromMessageId: answer,
    },
    sessions: [],
    messages: [],
  });
  h.db.write((tx) => transfer.importBatch(tx, agentId, [b, a], new Set()));
  const row = h.db.conn
    .prepare(
      `select c.id,c.parent_conversation_id,m.conversation_id,m.copied_from_id
   from conversations c join messages m on m.id=c.forked_from_message_id where c.title='Linked'`,
    )
    .get() as {
    id: string;
    conversation_id: string;
    parent_conversation_id: string;
    copied_from_id: string;
  };
  expect(row.parent_conversation_id).toBe(row.conversation_id);
  expect(row.conversation_id).not.toBe(a.conversation.id);
  expect(row.copied_from_id).toBe(answer);
  const service = createSessionsService(h.core, (id) => h.conversations.get(id));
  expect(service.messagesList({ conversationId: row.id, limit: 10 }).items).toEqual([]);
  expect(
    h.db.conn.prepare('select status from sessions where conversation_id=?').pluck().get(row.id),
  ).toBe('closed');
  expect(() => h.db.write((tx) => transfer.importBatch(tx, agentId, [b, b], new Set()))).toThrow(
    expect.objectContaining({ code: 'rpc.invalid_input' }),
  );
});

it('turns an archive control into inert content and ignores an imported trust claim', () => {
  const { transfer, request } = fixture();
  const row = request.messages[0];
  if (!row) throw new Error('missing fixture');
  const prepared = transfer.prepareHistory({
    ...request,
    messages: [
      {
        ...row,
        imported: false,
        blocks: [{ type: 'memory', text: 'old note', approvalId: 'archive-only' }],
      },
    ],
  });
  expect(prepared.messages[0]).not.toHaveProperty('imported');
  expect(prepared.messages[0]?.blocks[0]).toMatchObject({ type: 'code', language: 'json' });
});

it('requires a copied digest and binds a rendered cover even when it has no attachment', () => {
  const { request, replay } = fixture();
  const digest = 'blb_' + 'b'.repeat(64);
  const answer = request.messages[1];
  if (!answer) throw new Error('No answer');
  const src = 'koda-blob://' + digest;
  Object.assign(answer, {
    blocks: [
      {
        type: 'cards',
        layout: 'grid',
        cards: [
          {
            id: 'one',
            title: 'Archived image',
            image: src,
            action: { label: 'stale', href: 'file:///etc' },
          },
        ],
      },
    ],
  });
  let bound = false;
  h.ctx.attachments = {
    import(tx, id, files) {
      const raw = tx.conn.prepare('select blocks from messages where id=?').pluck().get(id);
      expect(JSON.parse(String(raw))).toEqual([
        {
          type: 'cards',
          layout: 'grid',
          cards: [{ id: 'one', title: 'Archived image', image: src }],
        },
      ]);
      expect(files).toEqual([]);
      bound = true;
    },
    copy() {
      throw new Error('unexpected copy');
    },
  };
  expect(replay).toThrow(expect.objectContaining({ code: 'rpc.invalid_input' }));
  request.copiedBlobs.add(digest);
  replay();
  expect(bound).toBe(true);
});

it('checks the exact source message, block index and digest before copying a rendered image', () => {
  const { transfer, request, answer } = fixture();
  const digest = 'blb_' + '7'.repeat(64);
  const message = request.messages[1];
  if (!message) throw new Error('Missing message');
  Object.assign(message, {
    blocks: [
      { type: 'text', markdown: 'Cover' },
      {
        type: 'images',
        images: [{ id: 'one', src: 'koda-blob://' + digest, width: 1, height: 1, alt: 'cover' }],
      },
    ],
  });
  const prepare = (expected: string) =>
    transfer.prepareHistory(
      request,
      (kind, owner, id) => kind === 'image_block' && owner === expected && id === digest,
    );
  expect(() => prepare(answer + ':0')).toThrow(
    expect.objectContaining({ code: 'rpc.invalid_input' }),
  );
  expect(() => prepare(h.ids.next('msg') + ':1')).toThrow(
    expect.objectContaining({ code: 'rpc.invalid_input' }),
  );
  expect(prepare(answer + ':1').blobIds).toEqual([digest]);
});

it('projects an unpublished archive without retaining payloads for live delivery', () => {
  const { replay } = fixture();
  const publish = vi.spyOn(h.ctx.hub, 'publish');
  const result = replay();
  expect(
    h.db.conn
      .prepare('select count(*) from messages where conversation_id=?')
      .pluck()
      .get(result.conversationId),
  ).toBe(2);
  expect(publish).not.toHaveBeenCalled();
});

it('replays two sessions from checked offsets and rolls back on a changed second record', () => {
  const { transfer, agentId, request, first, last, question, answer } = fixture();
  const index = transfer.index();
  try {
    const conversation = index.addConversation(request.conversation);
    for (const session of request.sessions) index.addSession(conversation, session);
    index.finishSessions(conversation, false);
    let length = 0;
    const rows = request.messages.map((message) => {
      const { data } = index.addMessage(
        conversation,
        message.sessionId,
        message,
        length,
        () => false,
      );
      length += data.length;
      return data;
    });
    const bytes = Buffer.concat(rows);
    const apply = (data: Buffer) =>
      h.db.write((tx) => {
        const staged = transfer.importStaged(
          agentId,
          index,
          (_, consume) => consume((offset, n) => data.subarray(offset, offset + n)),
          new Set(),
        );
        expect(staged.write(tx, () => false)).toBe(false);
        staged.publish(tx);
      });
    const changed = Buffer.from(bytes);
    changed[changed.length - 1] = 0;
    expect(() => apply(changed)).toThrow(expect.objectContaining({ code: 'rpc.invalid_input' }));
    expect(
      h.db.conn.prepare("select count(*) from conversations where origin='import'").pluck().get(),
    ).toBe(0);
    expect(h.db.conn.prepare('select count(*) from session_events').pluck().get()).toBe(0);
    apply(bytes);
    expect(
      h.db.conn
        .prepare('select parent_session_id from sessions where id=?')
        .pluck()
        .get(index.get(last)),
    ).toBe(index.get(first));
    expect(
      h.db.conn
        .prepare('select reply_to_id from messages where id=?')
        .pluck()
        .get(index.get(answer)),
    ).toBe(index.get(question));
    expect(
      h.db.conn
        .prepare('select reply_to_id from messages where id=?')
        .pluck()
        .get(index.get(question)),
    ).toBeNull();
  } finally {
    index.close();
  }
});

it('R5503: a cut between two writes leaves nothing to see, and the next start removes it', () => {
  const { transfer, agentId, request, question } = fixture();
  const index = transfer.index();
  try {
    const conversation = index.addConversation(request.conversation);
    for (const session of request.sessions) index.addSession(conversation, session);
    index.finishSessions(conversation, false);
    const rows: Buffer[] = [];
    for (const message of request.messages)
      rows.push(
        index.addMessage(
          conversation,
          message.sessionId,
          message,
          Buffer.concat(rows).length,
          () => false,
        ).data,
      );
    const bytes = Buffer.concat(rows);
    const begin = () =>
      transfer.importStaged(
        agentId,
        index,
        (_, consume) => consume((offset, n) => bytes.subarray(offset, offset + n)),
        new Set(),
      );
    const count = (table: string) =>
      h.db.conn
        .prepare('select count(*) from ' + table)
        .pluck()
        .get();
    const { conn } = h.db;
    const before = ['conversations', 'sessions', 'messages', 'session_events'].map(count);
    const cut = begin();
    expect(h.db.write((tx) => cut.write(tx, () => true))).toBe(true);
    expect(
      conn.prepare('select id from messages where id=?').get(index.get(question)),
    ).toBeDefined();
    expect(
      conn
        .prepare("select count(*) from conversations where origin='import' and deleted_at is null")
        .pluck()
        .get(),
    ).toBe(0);
    expect(transfer.discardUnpublished()).toBe(1);
    expect(['conversations', 'sessions', 'messages', 'session_events'].map(count)).toEqual(before);

    const whole = begin();
    let steps = 1;
    while (h.db.write((tx) => whole.write(tx, () => true))) steps += 1;
    // One for each message and one for the end of each session.
    expect(steps).toBe(request.messages.length + request.sessions.length);
    expect(() => {
      h.db.write((tx) => begin().publish(tx));
    }).toThrow();
    h.db.write((tx) => whole.publish(tx));
    expect(transfer.discardUnpublished()).toBe(0);
    whole.discard();
    expect(count('messages')).toBe(Number(before[2]) + request.messages.length);
  } finally {
    index.close();
  }
});
