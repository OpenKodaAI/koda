import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createKernelMeta } from '../../db';
import { migratedTestDb } from '../../db/testing';
import { createSearch, type SearchService } from '../../search';
import { createSessionsService } from '../runs/service';
import { engineHarness, type EngineHarness } from '../runs/testing';
import { messageSearchSource } from './search-source';

/**
 * `messages.search` over L25's index (S2): the message source registered with the search module,
 * kept current by the conversations' feed rows, and the engine reading matches through its
 * `MessageIndex` port (as compose wires it).
 */

let h: EngineHarness;
let agentId: string;
let conversationId: string;
let search: SearchService;
let sync: () => void = () => undefined;
let service: ReturnType<typeof createSessionsService>;
beforeEach(() => {
  h = engineHarness(migratedTestDb());
  ({ agentId, conversationId } = h.addAgent('Ada', { taskLimit: 8 }));
  search = createSearch({
    db: h.db,
    feed: h.feed,
    meta: createKernelMeta(h),
    clock: h.clock,
    logger: h.logger,
    onFeedAppended(handler) {
      sync = handler;
      return () => undefined;
    },
  });
  search.register(messageSearchSource(h.db));
  search.start();
  h.ctx.messageIndex = { matches: (c, q, limit) => search.messageMatches(c, q, limit) };
  service = createSessionsService(h.core, (id) => h.conversations.get(id));
});
afterEach(() => {
  search.stop();
  h.close();
});

function reply(text: string) {
  const { runId, messageId: userMessageId } = h.send(conversationId, 'question');
  const messageId = h.core.writer.startAgentMessage(runId, agentId);
  h.core.writer.delta(messageId, 'text', text);
  h.core.writer.complete(messageId, 'complete');
  h.core.transitions.apply(runId, 'final', 'system');
  sync();
  return { messageId, userMessageId };
}

const find = (q: string, cursor?: string) =>
  service.messagesSearch({ conversationId, q, ...(cursor ? { cursor } : {}) });

describe('messages.search over the index (L06 §3.1, L25 §5.1)', async () => {
  it('L25 AC 3: a term in a message body finds that message with its snippet; tool output never does', async () => {
    const { messageId } = reply('We moved the capybara deployment to Friday.');
    reply('Unrelated words');
    const page = await find('capybara deploy');
    expect(page.items.map((i) => i.messageId)).toEqual([messageId]);
    const [hit] = page.items;
    expect(hit?.author).toEqual({ kind: 'agent', agentId });
    expect(hit?.ranges.map(([s, e]) => hit.snippet.slice(s, e))).toEqual(['capybara', 'deploy']);
    expect((await find('unrelated')).items).toHaveLength(1);
    expect((await find('nothing-like-it')).items).toEqual([]);
  });

  it('pages newest first by ord with the cursor', async () => {
    const ids = Array.from({ length: 23 }, (_, i) => reply(`gecko number ${i}`).messageId);
    const first = await find('gecko');
    expect(first.items).toHaveLength(20);
    expect(first.items[0]?.messageId).toBe(ids.at(-1));
    expect(first.nextCursor).not.toBeNull();
    const second = await find('gecko', first.nextCursor ?? undefined);
    expect(second.items.map((i) => i.messageId)).toEqual(ids.slice(0, 3).reverse());
    expect(second.nextCursor).toBeNull();
  });

  it('L25 AC 19: a deleted message is no longer found; a deleted conversation is not found at all', async () => {
    const { messageId } = reply('the lonely axolotl');
    expect((await find('axolotl')).items).toHaveLength(1);
    service.messagesDelete(messageId, 'local-desktop');
    sync();
    expect((await find('axolotl')).items).toEqual([]);
    expect(
      h.db.conn
        .prepare("select count(*) from search_docs where kind = 'message' and entity_id = ?")
        .pluck()
        .get(messageId),
    ).toBe(0);
  });

  it('re-reads only the messages a conversation changed since its last feed row', () => {
    const source = messageSearchSource(h.db);
    const { messageId, userMessageId } = reply('first');
    expect(source.dependents('conversations', conversationId).sort()).toEqual(
      [messageId, userMessageId].sort(),
    );
    h.clock.advance(1_000);
    expect(source.dependents('conversations', conversationId)).toEqual([]);
    expect(source.dependents('agents', agentId)).toEqual([]);
    const later = reply('second');
    expect(source.dependents('conversations', conversationId)).toContain(later.messageId);
    expect(source.dependents('conversations', conversationId)).not.toContain(messageId);
  });

  it('R5505: after a restart the first change of a conversation re-reads only what the index lacks', () => {
    const old = reply('first');
    const gone = reply('second');
    h.clock.advance(1_000);
    sync();
    search.stop();
    sync = () => undefined;
    service.messagesDelete(gone.messageId, 'local-desktop');
    const later = reply('third');
    const times = h.db.conn
      .prepare(
        "select entity_id, updated_at from search_docs where kind = 'message' and parent_id = ?",
      )
      .raw();
    const restarted = messageSearchSource(h.db);
    const changed = restarted.dependents(
      'conversations',
      conversationId,
      (parent) => new Map(times.all(parent) as [string, number][]),
    );
    expect(changed.sort()).toEqual([gone.messageId, later.messageId, later.userMessageId].sort());
    expect(changed).not.toContain(old.messageId);
  });
});
