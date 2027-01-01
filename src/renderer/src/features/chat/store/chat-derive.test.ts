import { describe, expect, it } from 'vitest';
import { applySessionItem, emptyTranscript, type SessionStreamItem } from '@/services';
import { deriveChat } from './chat-derive';

const RUN = 'run_01JM0000000000000000000001';
const AGENT = 'agt_01JM0000000000000000000001';
const MESSAGE = 'msg_01JM0000000000000000000001';
const agents = new Map([[RUN, AGENT]]);

let seq = 0;
const event = (type: string, payload: object) =>
  ({
    kind: 'event',
    sessionId: 'ses_01JM0000000000000000000001',
    seq: (seq += 1),
    at: '2027-01-01T10:00:00Z',
    runId: RUN,
    type,
    payload: { messageId: MESSAGE, ...payload },
  }) as unknown as SessionStreamItem;

/** What the chat shows after each step of a run, as the Core sends them. */
const after = (...items: SessionStreamItem[]) =>
  deriveChat(items.reduce(applySessionItem, emptyTranscript('cnv_1')), agents, String);

const started = [
  event('run.queued', { runId: RUN }),
  event('run.state_changed', { runId: RUN, from: 'queued', to: 'running' }),
];
const created = event('message.created', { author: { kind: 'agent', agentId: AGENT }, blocks: [] });

describe('a thinking agent shows once (L06 §9)', () => {
  it('has a row of its own only until the Core writes its message', () => {
    expect(after(...started)).toMatchObject({ phase: 'thinking', awaiting: true, messages: [] });
    const chat = after(...started, created, event('step.started', {}));
    expect(chat).toMatchObject({ phase: 'thinking', awaiting: false });
    expect(chat.messages).toHaveLength(1);
    expect(chat.streamingId).toBe(chat.messages[0]?.id);
  });

  it('does not come back between the last word and the end of the run', () => {
    const done = event('message.completed', { status: 'complete' });
    expect(after(...started, created, done)).toMatchObject({ phase: 'thinking', awaiting: false });
  });

  it('comes back when a steered run goes on without a message', () => {
    const steered = event('message.completed', { status: 'steered' });
    expect(after(...started, created, steered)).toMatchObject({ awaiting: true });
  });
});

describe('a message to the group (L19 §5.1.1)', () => {
  const OTHER = 'run_01JM0000000000000000000002';
  const MIRA = 'agt_01JM0000000000000000000002';
  const ASK = 'msg_01JM0000000000000000000009';
  const both = new Map([
    [RUN, AGENT],
    [OTHER, MIRA],
  ]);
  const ask = event('message.created', {
    messageId: ASK,
    author: { kind: 'user' },
    blocks: [{ type: 'text', text: 'How do we stand?' }],
  });
  const queued = (runId: string, more: object = {}) =>
    event('run.queued', { runId, inputMessageId: ASK, ...more });
  const moved = (runId: string, from: string, to: string) =>
    event('run.state_changed', { runId, from, to });
  const shown = (...items: SessionStreamItem[]) =>
    deriveChat(items.reduce(applySessionItem, emptyTranscript('cnv_1')), both, String);

  it('stands in the chat, not in the queue, while the members read it', () => {
    const chat = shown(ask, queued(RUN, { listening: true }));
    expect(chat).toMatchObject({ listening: true, busy: true, queue: [], next: [] });
    expect(chat.messages.map((message) => message.id)).toHaveLength(1);
  });

  it('stays in the chat while other members still wait for their turn to answer it', () => {
    const chat = shown(
      ask,
      queued(RUN, { listening: true }),
      queued(OTHER),
      moved(RUN, 'queued', 'running'),
    );
    expect(chat).toMatchObject({ listening: false, busy: true, queue: [] });
    expect(chat.next).toHaveLength(1);
    expect(chat.messages).toHaveLength(1);
  });

  it('waits in the queue as before while an earlier message is being answered', () => {
    const chat = shown(
      event('run.queued', { runId: OTHER }),
      moved(OTHER, 'queued', 'running'),
      ask,
      queued(RUN, { listening: true }),
    );
    expect(chat).toMatchObject({ listening: false, next: [], messages: [] });
    expect(chat.queue).toHaveLength(1);
  });

  it('a message removed from the queue before anybody read it is gone', () => {
    const chat = shown(ask, queued(RUN, { listening: true }), moved(RUN, 'queued', 'cancelled'));
    expect(chat).toMatchObject({ listening: false, busy: false, messages: [] });
  });
});
