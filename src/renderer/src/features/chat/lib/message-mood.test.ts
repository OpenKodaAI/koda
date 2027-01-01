import type { Message, MessageBlock } from '@/domain';
import { messageMood } from './message-mood';

const message = (blocks: MessageBlock[]): Message => ({
  id: 'm',
  conversationId: 'c',
  author: { kind: 'agent', agentId: 'rune' },
  createdAt: '2026-12-10T10:00:00Z',
  blocks,
});

const decision: MessageBlock = {
  type: 'decision',
  id: 'd',
  title: 'Merge?',
  options: [{ id: 'yes', label: 'Yes' }],
};

describe('messageMood', () => {
  it('speaks while streaming text and works while tools run', () => {
    expect(messageMood(message([]), true, 'streaming')).toBe('speaking');
    expect(messageMood(message([]), true, 'working')).toBe('working');
    expect(
      messageMood(
        message([{ type: 'work', status: 'running', durationSeconds: 2, calls: [] }]),
        false,
        'idle',
      ),
    ).toBe('working');
  });

  it('waits on an unanswered decision, relaxes once answered', () => {
    expect(messageMood(message([decision]), false, 'idle')).toBe('waiting');
    expect(messageMood(message([{ ...decision, resolvedOptionId: 'yes' }]), false, 'idle')).toBe(
      'idle',
    );
  });

  it('looks troubled after reporting an error', () => {
    expect(
      messageMood(
        message([{ type: 'error', title: 'x', detail: 'y', retryable: false }]),
        false,
        'idle',
      ),
    ).toBe('error');
  });
});
