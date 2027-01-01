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
