import type { Conversation } from '@/domain';
import { agentHref, directChatOf } from './agent-links';

type C = Pick<Conversation, 'id' | 'kind' | 'agentIds'>;
const conversations: C[] = [
  { id: 'launch', kind: 'channel', agentIds: ['nova', 'rune'] },
  { id: 'dm-nova', kind: 'dm', agentIds: ['nova'] },
  { id: 's-1', kind: 'session', agentIds: ['rune'] },
];

describe('agent links', () => {
  it('finds the direct chat of an agent', () => {
    expect(directChatOf('nova', conversations)).toBe('dm-nova');
    expect(directChatOf('rune', conversations)).toBeUndefined();
  });

  it('opens the direct chat, or the agent page when there is none', () => {
    const launch = conversations[0]!;
    expect(agentHref('nova', launch, conversations)).toBe('/chat/dm-nova');
    expect(agentHref('rune', launch, conversations)).toBe('/agents/rune');
  });

  it('is not a link inside the agent own direct chat', () => {
    expect(agentHref('nova', conversations[1]!, conversations)).toBeUndefined();
    expect(agentHref('rune', conversations[1]!, conversations)).toBe('/agents/rune');
  });
});
