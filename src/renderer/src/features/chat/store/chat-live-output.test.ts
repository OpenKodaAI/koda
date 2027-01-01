import { beforeEach, describe, expect, it } from 'vitest';
import type { MessageBlock } from '@/domain';
import type { SessionStreamItem } from '@/services';
import { seedChat } from './chat-fixtures';
import { resetChatStore, useChatStore } from './chat-store';

const ID = 'c1';
const ses = 'ses_01JM0CK0000000000000000001' as const;
const run = 'run_01JM0CK0000000000000000001' as const;
const stp = 'stp_01JM0CK0000000000000000001' as const;
const msg = 'msg_01JM0CK0000000000000000001';

let seq = 0;
const event = (type: string, payload: Record<string, unknown>): SessionStreamItem =>
  ({
    kind: 'event',
    sessionId: ses,
    seq: (seq += 1),
    type,
    v: 1,
    at: '2026-01-01T00:00:00.000Z',
    runId: run,
    payload,
  }) as SessionStreamItem;
const output = (offset: number, text: string): SessionStreamItem => ({
  kind: 'tool.output',
  sessionId: ses,
  runId: run,
  stepId: stp,
  offset,
  text,
});

const work = (status: 'running' | 'done', preview?: string): MessageBlock => ({
  type: 'work',
  durationSeconds: 1,
  status: status === 'running' ? 'running' : 'done',
  calls: [
    {
      id: stp,
      kind: 'run',
      label: 'shell',
      status,
      ...(preview ? { output: preview } : {}),
    },
  ],
});

const calls = () => {
  const block = useChatStore.getState().chats[ID]?.messages[0]?.blocks[0];
  return block?.type === 'work' ? block.calls : [];
};

beforeEach(() => {
  resetChatStore();
  seed();
});

function seed() {
  seq = 0;
  seedChat(ID);
  useChatStore.getState().applyItems(ID, [
    event('message.created', {
      messageId: msg,
      author: { kind: 'agent', agentId: 'agt_01JM0CK0000000000000000001' },
      blocks: [work('running')],
    }),
  ]);
}

describe('live tool output on the running row (follow-up C)', () => {
  it('shows the output of the running tool on its row as it comes in', () => {
    useChatStore.getState().applyItems(ID, [output(0, '$ npm test\n'), output(11, 'ok 1\n')]);
    expect(calls()[0]?.output).toBe('$ npm test\nok 1\n');
  });

  it('drops it when the tool finishes: the row keeps what the Core stored', () => {
    useChatStore.getState().applyItems(ID, [output(0, 'partial')]);
    useChatStore.getState().applyItems(ID, [
      event('tool.finished', { stepId: stp, runId: run, resultBytes: 7, truncated: false }),
      event('message.block_updated', {
        messageId: msg,
        index: 0,
        block: work('done', 'final result'),
      }),
    ]);
    expect(calls()[0]?.output).toBe('final result');
  });

  it('never replaces the Core’s own output of a row that is not running', () => {
    useChatStore
      .getState()
      .applyItems(ID, [
        event('message.block_updated', { messageId: msg, index: 0, block: work('done', 'stored') }),
        output(0, 'late'),
      ]);
    expect(calls()[0]?.output).toBe('stored');
  });
});
