import type { Message, MessageBlock } from '@/domain';
import { isPondering, messageMood } from './message-mood';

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

  it('thinks until there is a word or a step, and says so only then', () => {
    const working = message([{ type: 'work', status: 'running', durationSeconds: 2, calls: [] }]);
    expect(messageMood(message([]), true, 'thinking')).toBe('thinking');
    expect(isPondering(message([]), true, 'thinking')).toBe(true);
    // The line of work already says what goes on.
    expect(isPondering(working, true, 'thinking')).toBe(false);
    expect(messageMood(working, true, 'thinking')).toBe('working');
    expect(isPondering(message([]), true, 'streaming')).toBe(false);
    expect(isPondering(message([]), false, 'thinking')).toBe(false);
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
