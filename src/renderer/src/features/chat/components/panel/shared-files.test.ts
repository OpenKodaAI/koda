import { expect, it } from 'vitest';
import type { Message, ServiceBlock } from '@/domain';
import { sharedFiles } from './shared-files';

const card = (outcome: ServiceBlock['outcome']): ServiceBlock => ({
  type: 'service',
  integrationId: 'notion',
  toolCallId: outcome,
  outcome,
  items: [
    { kind: 'page', title: `A page ${outcome}`, url: 'https://www.notion.so/a' },
    { kind: 'page', title: 'A page without an address' },
    { kind: 'contact', title: 'Ines Moreau', url: 'https://www.notion.so/b' },
  ],
});

it('lists what an agent made at a service, and not what it found or deleted there', () => {
  const message: Message = {
    id: 'm',
    conversationId: 'c',
    author: { kind: 'agent', agentId: 'rune' },
    createdAt: '2027-01-02T10:00:00.000Z',
    blocks: [card('found'), card('created'), card('deleted')],
  };
  expect(sharedFiles([message])).toMatchObject([
    { name: 'A page created', kind: 'link', detail: 'Notion', messageId: 'm' },
  ]);
});
