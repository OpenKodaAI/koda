import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migratedTestDb } from '../../db/testing';
import { engineHarness, type EngineHarness } from '../runs/testing';
import { createSessionsService } from '../runs/service';
import { messageSearchSource } from './search-source';

/**
 * The message documents L06 offers L25 (§5.19). L25 does not index the `message` kind yet, so the
 * criteria are checked at the source: what a document holds, when it is hidden and when it is gone.
 */

let h: EngineHarness;
let agentId: string;
let conversationId: string;
beforeEach(() => {
  h = engineHarness(migratedTestDb());
  ({ agentId, conversationId } = h.addAgent('Ada', { taskLimit: 8 }));
});
afterEach(() => h.close());

function reply(cnv: string, text: string) {
  const { runId } = h.send(cnv, 'question');
  const messageId = h.core.writer.startAgentMessage(runId, agentId);
  h.core.writer.delta(messageId, 'text', text);
  h.core.writer.complete(messageId, 'complete');
  h.core.transitions.apply(runId, 'final', 'system');
  return messageId;
}

const title = (id: string) =>
  h.db.conn.prepare('select title from conversations where id = ?').pluck().get(id) as string;

describe('message search documents (L06 §5.19)', () => {
  it('L25 AC 3: a message body holds its text with the conversation as parent and title', () => {
    const messageId = reply(conversationId, 'the aardvark sleeps');
    const doc = messageSearchSource(h.db).document(messageId);
    expect(doc).toMatchObject({
      title: title(conversationId),
      body: 'the aardvark sleeps',
      parentId: conversationId,
      hidden: false,
    });
    expect(messageSearchSource(h.db).entityIds()).toContain(messageId);
  });

  it('L25 AC 4: messages of a hidden conversation are hidden documents', () => {
    const messageId = reply(conversationId, 'worker output');
    h.db.write((tx) =>
      tx.conn.prepare('update conversations set hidden = 1 where id = ?').run(conversationId),
    );
    expect(messageSearchSource(h.db).document(messageId)?.hidden).toBe(true);
  });

  it('L25 AC 19: a deleted message or conversation leaves no document', () => {
    const kept = reply(conversationId, 'keep me');
    const gone = reply(conversationId, 'unique quokka');
    const service = createSessionsService(h.core, (id) => h.conversations.get(id));
    service.messagesDelete(gone, 'local-desktop');
    const source = messageSearchSource(h.db);
    expect(source.document(gone)).toBeNull();
    expect(source.entityIds()).not.toContain(gone);
    h.db.write((tx) =>
      tx.conn.prepare('update conversations set deleted_at = 1 where id = ?').run(conversationId),
    );
    expect(source.document(kept)).toBeNull();
    expect(source.entityIds()).toEqual([]);
  });
});
