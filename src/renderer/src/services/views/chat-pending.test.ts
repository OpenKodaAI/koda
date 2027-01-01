import { describe, expect, it } from 'vitest';
import type { MessageEntity } from '@koda/contracts/entities/message';
import type { SessionStreamItem } from '@koda/contracts/entities/session-events';
import { applySessionItem, emptyTranscript, hiddenInputs, type Transcript } from './chat';

const id = <P extends string>(prefix: P, n: number) =>
  `${prefix}_${String(n).padStart(26, '0')}` as const;
const SESSION = id('ses', 1);
const CONVERSATION = id('cnv', 1);
const HOST = id('hst', 1);

function message(n: number, more: Partial<MessageEntity> = {}): MessageEntity {
  return {
    id: id('msg', n),
    conversationId: CONVERSATION,
    author: { kind: 'user' },
    createdAt: '2026-12-30T00:00:00.000Z',
    blocks: [{ type: 'text', markdown: `Message ${n.toString()}` }],
    ...more,
  };
}
const waits = (n: number, state: 'sending' | 'waiting' | 'failed' = 'waiting') =>
  message(n, { pending: { state, hostId: HOST, runId: id('run', n) } });
const pending = (messages: MessageEntity[], hidden: `msg_${string}`[] = []): SessionStreamItem => ({
  kind: 'session.pending',
  sessionId: SESSION,
  messages,
  hidden,
});
const created = (n: number, seq: number, author: MessageEntity['author']): SessionStreamItem => ({
  kind: 'event',
  sessionId: SESSION,
  seq,
  at: '2026-12-30T00:00:01.000Z',
  runId: null,
  type: 'message.created',
  v: 1,
  payload: { messageId: id('msg', n), author, blocks: message(n).blocks },
});
const start = (messages: MessageEntity[]): Transcript =>
  emptyTranscript(CONVERSATION, { items: messages, asOf: { sessionId: SESSION, seq: 1 } });
const ids = (state: Transcript) => state.messages.map((row) => Number(row.id.slice(4)));

describe('messages that wait for a host (L24b §5.25)', () => {
  it('replaces the list with each item and keeps what is stored', () => {
    let state = applySessionItem(start([message(1)]), pending([waits(2, 'sending'), waits(3)]));
    expect(ids(state)).toEqual([1, 2, 3]);
    state = applySessionItem(state, pending([waits(3, 'failed')]));
    expect(ids(state)).toEqual([1, 3]);
    expect(state.messages[1]?.pending?.state).toBe('failed');
    state = applySessionItem(state, pending([]));
    expect(ids(state)).toEqual([1]);
    expect(applySessionItem(state, pending([]))).toBe(state);
  });

  it('puts the answers before the ones that still wait, and knows a message that arrived', () => {
    const file = {
      ...{ blobId: `sha256:${'a'.repeat(64)}` as const, name: 'a.txt' },
      ...{ mime: 'text/plain', sizeBytes: 1 },
    };
    let state = start([{ ...waits(2), attachments: [file] }, waits(3)]);
    state = applySessionItem(state, created(2, 2, { kind: 'user' }));
    state = applySessionItem(state, created(4, 3, { kind: 'agent', agentId: id('agt', 1) }));
    expect(ids(state)).toEqual([2, 4, 3]);
    expect(state.messages[0]).toMatchObject({ attachments: [file] });
    expect(state.messages[0]?.pending).toBeUndefined();
    // The list is older than the event: the stored message stays as it is.
    state = applySessionItem(state, pending([waits(2), waits(3)]));
    expect(ids(state)).toEqual([2, 4, 3]);
    expect(state.messages[0]?.pending).toBeUndefined();
  });

  it('shows a message whose deletion is owed as deleted', () => {
    const state = applySessionItem(start([message(1), message(2)]), pending([], [id('msg', 1)]));
    expect(state.messages.map(({ status, blocks }) => [status, blocks.length])).toEqual([
      ['deleted', 0],
      [undefined, 1],
    ]);
  });

  it('keeps a message in its place while its run is queued', () => {
    const run = { state: 'queued' as const, modelOpen: false, toolOpen: false };
    const state = {
      ...start([message(1), waits(2)]),
      runs: {
        [id('run', 1)]: { ...run, inputMessageId: id('msg', 1) },
        [id('run', 2)]: { ...run, inputMessageId: id('msg', 2) },
      },
    };
    expect([...hiddenInputs(state)]).toEqual([id('msg', 1)]);
  });
});
