import { describe, expect, it } from 'vitest';
import type { Message, MessageBlock } from '@/domain';
import { messagePreview, messageText } from './message-text';

const message = (...blocks: MessageBlock[]): Message => ({
  id: 'm',
  conversationId: 'c',
  author: { kind: 'agent', agentId: 'rune' },
  createdAt: '2027-01-02T10:00:00.000Z',
  blocks,
});

const card: MessageBlock = {
  type: 'service',
  integrationId: 'notion',
  toolCallId: 'call',
  outcome: 'found',
  items: [
    { kind: 'page', title: 'How we ship', url: 'https://www.notion.so/a' },
    { kind: 'page', title: 'A page with_underscores' },
  ],
};

describe('the text of a message', () => {
  it('is its words, without the cards beside them', () => {
    const both = message({ type: 'text', markdown: 'Two **pages**.' }, card);
    expect(messageText(both)).toBe('Two **pages**.');
    expect(messagePreview(both)).toBe('Two pages.');
  });

  it('is what the card of a service lists, when there are no words', () => {
    expect(messageText(message(card))).toBe(
      '- [How we ship](https://www.notion.so/a)\n- A page with_underscores',
    );
    expect(messagePreview(message(card))).toBe('How we ship · A page with_underscores');
  });

  it('cuts a preview to the room there is', () => {
    expect(messagePreview(message(card), 10)).toBe('How we sh…');
  });
});
